import type { Camera } from './camera';

export interface Box { x0: number; y0: number; x1: number; y1: number }
const overlaps = (a: Box, b: Box): boolean => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;

/** Screen boxes already taken by labels. */
export class Placed {
  private readonly boxes: Box[] = [];
  free(b: Box): boolean {
    for (const o of this.boxes) if (overlaps(b, o)) return false;
    return true;
  }
  add(b: Box): void { this.boxes.push(b); }
}

/** Whether a label box touches the screen; boxes wholly off screen are never shown, so they must not hide names. */
export const onScreen = (b: Box, cam: Camera): boolean => b.x1 > 0 && b.x0 < cam.w && b.y1 > 0 && b.y0 < cam.h;
