import { fromBase58 } from '../shared/solana.js';
import { h, svg } from './dom.js';

// Everyone's key is cut differently. The teeth come from their real public
// key, so two people never hang the same key on the rack.

export const COLOURS = ['coral', 'teal', 'mustard', 'pink', 'sky', 'lilac'];

export function teeth(key) {
  const raw = fromBase58(key, 32) ?? new Uint8Array(32);
  return Array.from({ length: 7 }, (_, i) => 3 + (raw[i * 4 + 1] % 5) * 2);
}

/** A whole key, hanging. */
export function keySvg(key) {
  let path = 'M27 36V104l5 6 5-6';
  teeth(key).reverse().forEach((depth, i) => {
    const y = 100 - i * 8;
    path += `V${y}h${depth}v-4h-${depth}`;
  });
  path += 'V36z';
  return svg('svg', { viewBox: '0 0 64 114', class: 'key', 'aria-hidden': 'true' },
    svg('path', { d: path, class: 'metal' }),
    svg('path', { d: 'M32 4a17 17 0 1 0 0 34a17 17 0 1 0 0-34zm0 7a5.5 5.5 0 1 1 0 11a5.5 5.5 0 1 1 0-11z', 'fill-rule': 'evenodd', class: 'metal' }),
    svg('path', { d: 'M29.5 40V100', class: 'groove' }));
}

/** A person's fob: a motel room tag with their name on it. */
export function fob(name, colour, extra) {
  return h(`div.fob.${COLOURS[colour % COLOURS.length]}`,
    svg('svg', { viewBox: '0 0 100 64', preserveAspectRatio: 'none', 'aria-hidden': 'true' },
      svg('path', { d: 'M8 26L42 4Q50 -1 58 4L92 26Q100 32 92 38L58 60Q50 65 42 60L8 38Q0 32 8 26z' })),
    h('span', name), extra);
}

/** A keyhole seen from the front, with or without someone's key in it. */
export function hole({ colour = null, turned = false, mine = false, label }) {
  return h(`div.hole${colour === null ? '' : `.${COLOURS[colour % COLOURS.length]}`}${turned ? '.turned' : ''}${mine ? '.mine' : ''}`,
    { role: 'img', 'aria-label': label },
    svg('svg', { viewBox: '0 0 48 48', 'aria-hidden': 'true' },
      svg('circle', { cx: 24, cy: 24, r: 22, class: 'plate' }),
      svg('path', { d: 'M24 13a6 6 0 0 1 3 11.200L29 35H19L21 24.200A6 6 0 0 1 24 13z', class: 'slot' }),
      svg('g', { class: 'bow' },
        svg('rect', { x: 15, y: 6, width: 18, height: 36, rx: 9 }),
        svg('circle', { cx: 24, cy: 14, r: 3, class: 'eye' }))));
}
