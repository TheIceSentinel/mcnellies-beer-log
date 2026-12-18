// Rating scale, matching the paper log: star = Love, up arrow = Like, blank = unrated,
// down arrow = Dislike, "worst" or a frowny face = Hate. Saved as words in column D.
export const RATINGS = [
  { code: '', emoji: '', label: 'No rating' },
  { code: 'love', emoji: '❤️', label: 'Love' },
  { code: 'neutral', emoji: '😐', label: 'Neutral' },
  { code: 'like', emoji: '👍', label: 'Like' },
  { code: 'dislike', emoji: '👎', label: 'Dislike' },
  { code: 'hate', emoji: '🤮', label: 'Hate' }
];
export const ratingEmoji = (code) => RATINGS.find(r => r.code === code)?.emoji ?? '';
export const ratingLabel = (code) => RATINGS.find(r => r.code === (code || ''))?.label ?? 'No rating';
