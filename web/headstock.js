// Draws the headstock and says where each tuning-peg button goes.

const W = 360;
const H = 330;

const range = (n, from, to) => Array.from({ length: n }, (_, i) => (n === 1 ? from : from + ((to - from) * i) / (n - 1)));

const HEADS = {
  uke: {
    wood: ['#a8602f', '#7c3f1c'],
    nut: { y: 262, x: [149, 211], neck: [142, 218] },
    shape: 'M142 264 C142 244 122 240 118 218 L108 66 C106 38 122 30 142 34 C160 38 166 22 180 22 C194 22 200 38 218 34 C238 30 254 38 252 66 L242 218 C238 240 218 244 218 264 Z',
    pegs: () => [
      { x: 138, y: 194, bx: 46 }, { x: 146, y: 92, bx: 46 },
      { x: 214, y: 92, bx: 314 }, { x: 222, y: 194, bx: 314 },
    ],
  },
  acoustic: {
    wood: ['#6b3a26', '#3f2018'],
    nut: { y: 270, x: [146, 214], neck: [138, 222] },
    shape: 'M138 272 C138 252 118 250 114 230 L104 40 C104 24 116 20 132 24 C152 29 164 14 180 14 C196 14 208 29 228 24 C244 20 256 24 256 40 L246 230 C242 250 222 252 222 272 Z',
    pegs: () => [
      { x: 132, y: 218, bx: 46 }, { x: 139, y: 138, bx: 46 }, { x: 146, y: 58, bx: 46 },
      { x: 214, y: 58, bx: 314 }, { x: 221, y: 138, bx: 314 }, { x: 228, y: 218, bx: 314 },
    ],
  },
  inline: {
    wood: ['#efc584', '#d79f57'],
    nut: { y: 288, x: [146, 214], neck: [138, 222] },
    shape: 'M138 290 C138 272 118 274 116 254 L124 40 C126 12 158 2 192 6 C240 10 262 44 246 76 C236 96 216 100 220 126 C224 150 238 160 236 184 C234 214 222 240 222 290 Z',
    pegs: (n) => range(n, 254, 28).map((y, i) => ({ x: range(n, 143, 204)[i], y, bx: 58 })),
  },
};

/** Fills `root` with the drawing. Returns { pluck(i, strength), frame(time) }. */
export function drawHeadstock(root, kind, count) {
  const head = HEADS[kind];
  const pegs = head.pegs(count);
  const nutX = range(count, ...head.nut.x);
  const { y: nutY, neck } = head.nut;

  const shafts = pegs.map((p) => `<path d="M${p.bx} ${p.y}H${p.x}"/>`).join('');
  const posts = pegs.map((p) => `<circle cx="${p.x}" cy="${p.y}" r="7.5"/><circle cx="${p.x}" cy="${p.y}" r="3" class="post-hole"/>`).join('');
  const strings = pegs.map((p, i) => `<path class="string" data-i="${i}" stroke-width="${(2.8 - (1.6 * i) / (count - 1)).toFixed(2)}"/>`).join('');

  root.innerHTML = `
    <svg viewBox="0 0 ${W} ${H}" aria-hidden="true">
      <defs>
        <linearGradient id="wood" x1="0" x2="1" y1="0" y2="1">
          <stop stop-color="${head.wood[0]}"/><stop offset="1" stop-color="${head.wood[1]}"/>
        </linearGradient>
        <linearGradient id="fade" x1="0" x2="0" y1="0" y2="1">
          <stop offset=".84" stop-color="#fff"/><stop offset="1" stop-color="#000"/>
        </linearGradient>
        <mask id="fadeout"><rect width="${W}" height="${H}" fill="url(#fade)"/></mask>
      </defs>
      <g mask="url(#fadeout)">
        <g class="shafts">${shafts}</g>
        <rect class="neck" x="${neck[0]}" y="${nutY}" width="${neck[1] - neck[0]}" height="${H - nutY}"/>
        <path class="head" d="${head.shape}" fill="url(#wood)"/>
        <g class="posts">${posts}</g>
        <rect class="nut" x="${neck[0] - 1}" y="${nutY - 4}" width="${neck[1] - neck[0] + 2}" height="9" rx="2"/>
        ${strings}
      </g>
    </svg>`;

  const paths = [...root.querySelectorAll('.string')];
  const energy = pegs.map(() => 0);
  const line = (i, sway) => {
    const x = nutX[i];
    const mid = (pegs[i].y + nutY) / 2;
    const midX = (pegs[i].x + x) / 2;
    return `M${pegs[i].x} ${pegs[i].y}Q${midX + sway} ${mid} ${x} ${nutY}Q${x - sway} ${(nutY + H) / 2} ${x} ${H}`;
  };
  paths.forEach((p, i) => p.setAttribute('d', line(i, 0)));

  return {
    positions: pegs.map((p) => ({ left: `${(100 * p.bx) / W}%`, top: `${(100 * p.y) / H}%` })),
    pluck(i, strength) {
      energy[i] = Math.max(energy[i], strength);
    },
    frame(time) {
      energy.forEach((e, i) => {
        if (e === 0) return;
        energy[i] = e < 0.03 ? 0 : e * 0.93;
        paths[i].setAttribute('d', line(i, energy[i] * 7 * Math.sin(time * 0.09)));
      });
    },
  };
}
