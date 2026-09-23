// Генерирует иконки расширения (восьмиугольник «стоп» с белой полосой) в src/icons/.
// Обычный вариант — красный, вариант «выключено» — серый. Результат коммитится в репозиторий.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { encodePng } from './lib/png.ts';
import { ROOT } from './lib/paths.ts';

type Rgb = readonly [number, number, number];

const SIZES = [16, 32, 48, 128] as const;
const VARIANTS: Record<string, Rgb> = {
  icon: [0xd3, 0x2f, 0x2f],
  'icon-off': [0x8a, 0x8f, 0x98],
};
const SUPERSAMPLE = 8;

/** 0 — прозрачный фон, 1 — фигура, 2 — белая полоса. Координаты в диапазоне [-1, 1]. */
function shapeAt(x: number, y: number): 0 | 1 | 2 {
  const inradius = 0.94;
  const ax = Math.abs(x);
  const ay = Math.abs(y);
  // Правильный восьмиугольник: расстояние до всех восьми сторон не больше вписанного радиуса.
  const inOctagon = ax <= inradius && ay <= inradius && ax + ay <= inradius * Math.SQRT2;
  if (!inOctagon) return 0;
  if (ax <= 0.6 && ay <= 0.19) return 2;
  return 1;
}

function render(size: number, color: Rgb): Uint8Array {
  const pixels = new Uint8Array(size * size * 4);
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let shape = 0;
      let bar = 0;
      for (let sy = 0; sy < SUPERSAMPLE; sy++) {
        for (let sx = 0; sx < SUPERSAMPLE; sx++) {
          const x = ((px + (sx + 0.5) / SUPERSAMPLE) / size) * 2 - 1;
          const y = ((py + (sy + 0.5) / SUPERSAMPLE) / size) * 2 - 1;
          const s = shapeAt(x, y);
          if (s !== 0) shape++;
          if (s === 2) bar++;
        }
      }
      const total = SUPERSAMPLE * SUPERSAMPLE;
      const alpha = shape / total;
      // Доля белого среди покрытых субпикселей.
      const white = shape === 0 ? 0 : bar / shape;
      const i = (py * size + px) * 4;
      pixels[i] = Math.round(color[0] + (255 - color[0]) * white);
      pixels[i + 1] = Math.round(color[1] + (255 - color[1]) * white);
      pixels[i + 2] = Math.round(color[2] + (255 - color[2]) * white);
      pixels[i + 3] = Math.round(alpha * 255);
    }
  }
  return pixels;
}

const outDir = join(ROOT, 'src', 'icons');
mkdirSync(outDir, { recursive: true });
for (const [name, color] of Object.entries(VARIANTS)) {
  for (const size of SIZES) {
    const file = join(outDir, `${name}-${size}.png`);
    writeFileSync(file, encodePng(size, size, render(size, color)));
    console.log(`  ${file}`);
  }
}
