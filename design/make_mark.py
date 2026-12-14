# One master mark: pint glass + foam + "100" as outlined paths (no font needed at render time).
from fontTools.ttLib import TTFont
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.pens.boundsPen import BoundsPen
import sys
out = sys.argv[1]
f = TTFont('/usr/share/fonts/truetype/liberation/LiberationSerif-Bold.ttf')
gs = f.getGlyphSet(); cmap = f.getBestCmap(); upm = f['head'].unitsPerEm
# lay out "100" with advance widths, tracking -2%
x = 0; parts = []
for ch in '100':
    g = cmap[ord(ch)]; parts.append((g, x)); x += f['hmtx'][g][0] - upm*0.02
total = x + upm*0.02
# bounds
bp = BoundsPen(gs)
for g, dx in parts:
    tp = TransformPen(bp, (1,0,0,1,dx,0)); gs[g].draw(tp)
xmin,ymin,xmax,ymax = bp.bounds
# target: text height 21 units, centered at x=50, baseline so glyph box centered at y=61
H = 21.0; s = H/(ymax-ymin); w=(xmax-xmin)*s
ox = 50 - w/2 - xmin*s; oy = 61 + H/2 + ymin*s   # y flips
pen = SVGPathPen(gs)
for g, dx in parts:
    tp = TransformPen(pen, (s,0,0,-s, ox+dx*s, oy)); gs[g].draw(tp)
text_d = pen.getCommands()
# glass geometry (viewBox 0 0 100 100)
TL,TR,BR,BL = (21,10),(79,10),(71,91),(29,91)
def xat(y, left):
    t=(y-10)/81; return (21+8*t) if left else (79-8*t)
fy = 28
glass = f"M{TL[0]} {TL[1]}H{TR[0]}L{BR[0]} {BR[1]}H{BL[0]}Z"
foam = f"M{TL[0]} {TL[1]}H{TR[0]}L{xat(fy,False):.2f} {fy}H{xat(fy,True):.2f}Z"
mark = f'''<g class="mark-art">
  <path d="{glass}" fill="#1C3626"/>
  <path d="{foam}" fill="#F3EDDF"/>
  <path d="{text_d}" fill="#C9A15E"/>
  <path d="{glass}" fill="none" stroke="#C9A15E" stroke-width="5" stroke-linejoin="round"/>
</g>'''
open(f'{out}/mark-inner.svg.txt','w').write(mark)
open(f'{out}/mark.svg','w').write(f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">{mark}</svg>')
# app icons: background + mark scaled into a safe zone
def icon(scale, name):
    t = (100 - 100*scale)/2
    open(f'{out}/{name}.svg','w').write(f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="#13261B"/><g transform="translate({t} {t}) scale({scale})">{mark}</g></svg>')
icon(0.80, 'icon'); icon(0.62, 'icon-maskable')
print('text path chars', len(text_d))
