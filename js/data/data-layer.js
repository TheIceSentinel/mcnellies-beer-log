// The app's only door to stored data. Screens call these methods and never know
// whether a Google Sheet or a SQLite API sits behind them.
//
// interface DataLayer {
//   load(): Promise<{
//     drinkers: string[],                       // ['James', 'Rachel']
//     user: { email, drinker, name },           // who is signed in
//     history: { [drinker]: HistoryRow[] },     // HistoryRow = { row, date: 'YYYY-MM-DD', brewery, name }
//     menu: MenuItem[],                         // MenuItem = { key, section, brewery, name, style, abv, price, isNew, ... }
//     aliases: Alias[],                         // Alias = { historyBrewery, historyName, menuKey, verdict }
//     serverTime: string
//   }>
//   logEntries(entries: Entry[]): Promise<{ results: { id, status: 'saved'|'duplicate' }[] }>
//                                             // Entry = { id, who: 'James'|'Rachel'|'Both', date, brewery, name, menuKey? }
//   saveAlias(alias: Alias): Promise<{ alias, status: 'created'|'updated' }>
//   editEntries(changes: Change[]): Promise<{ results }>    // Change = { drinker, row, expect: {date, brewery, name}, set: {date, brewery, name} }
//   deleteEntries(changes: Change[]): Promise<{ results }>  // same, without set; at most one change per drinker
// }
// 'conflict' means the row in storage no longer matches "expect": reload and ask again.
//
// Errors are thrown as DataError. code 'network' means the request never got an
// answer (offline, timeout): the outbox keeps the entry and retries later.
// 'unauthenticated' means get a fresh Google ID token and retry once.

export class DataError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'DataError';
    this.code = code;
  }
  get retryable() { return this.code === 'network' || this.code === 'busy' || this.code === 'server_error'; }
}

/** Apps Script web app adapter. */
export class SheetsAdapter {
  /**
   * @param {{ endpoint: string, getIdToken: (opts?: {fresh?: boolean}) => Promise<string>, timeoutMs?: number }} opts
   */
  constructor({ endpoint, getIdToken, timeoutMs = 45000 }) {
    this.endpoint = endpoint;
    this.getIdToken = getIdToken;
    this.timeoutMs = timeoutMs;
  }

  club(payload) { return this.#call('club',payload); }
  load() { return this.#call('bootstrap', {}); }
  logEntries(entries) { return this.#call('log', { entries }); }
  saveAlias(alias) { return this.#call('alias', { alias }); }
  editEntries(changes) { return this.#call('edit', { changes }); }
  deleteEntries(changes) { return this.#call('delete', { changes }); }

  async #call(action, payload, retried = false) {
    const idToken = await this.getIdToken({ fresh: retried });
    let res;
    try {
      res = await fetch(this.endpoint, {
        method: 'POST',
        // text/plain keeps this a "simple" request, so the browser sends no CORS preflight
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ action, idToken, ...payload }),
        redirect: 'follow',
        signal: AbortSignal.timeout(this.timeoutMs)
      });
    } catch (err) {
      throw new DataError('network', err.message);
    }
    if (!res.ok) throw new DataError('network', `HTTP ${res.status}`);
    let body;
    try { body = await res.json(); } catch { throw new DataError('server_error', 'Unreadable response'); }
    if (!body.ok) {
      if (body.error === 'unauthenticated' && !retried) return this.#call(action, payload, true);
      throw new DataError(body.error ?? 'server_error', body.message ?? 'Request failed');
    }
    return body;
  }
}

/** Entry IDs are made on the phone so an offline retry can't double-log. */
export function newEntryId() {
  return crypto.randomUUID().replace(/-/g, '');
}
