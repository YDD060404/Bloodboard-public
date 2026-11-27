import type { Coord } from './engine-global';

/** With dimensions this maps a point on the drawn pitch. Without them it rotates a heading. */
export function pitchViewPoint({ x, y }: Coord, degrees: number, width = 0, height = 0): Coord {
  switch (degrees) {
    case 90: return { x: height - y, y: x };
    case -90: return { x: y, y: width - x };
    case 180:
    case -180: return { x: width - x, y: height - y };
    default: return { x, y };
  }
}
