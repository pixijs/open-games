import type { CameraState, KlippOptions } from '@pmndrs/klipp';
import { cameraState, hardLookAt, Klipp } from '@pmndrs/klipp';
import type { Camera3D } from '@pixi/3d';

/** A blend cranes up over whatever lies between its two shots: this much lift per metre apart, at most this much. */
const ARC_PER_METRE = 0.18;
const MAX_ARC = 5;

/**
 * Klipp for Pixi 3D: puts the shot Klipp picks and blends onto a {@link Camera3D}.
 *
 * Klipp's core never touches a renderer, so the integration is this `write` override plus seeding new virtual cameras
 * from the camera's current pose. Both sides agree on conventions (cameras face -Z, Y up, FOV in degrees), so the state
 * copies across field for field.
 *
 * A long blend also cranes up through its middle, so it flies over the trees and barriers between two shots rather
 * than through them.
 */
export class KlippPixi extends Klipp {
  public readonly camera: Camera3D;

  /** The blend under way, and how far it cranes up at its middle. */
  private _blendTo: string | null = null;
  private _arc = 0;
  /** The shot's lens and a craned-up one, both aimed straight at what the blend looks at. */
  private readonly _level = cameraState.create();
  private readonly _craned = cameraState.create();
  private readonly _cranedRotation: [number, number, number, number] = [0, 0, 0, 1];

  constructor(camera: Camera3D, options: Omit<KlippOptions, 'initialCameraState'> = {}) {
    super({ ...options, initialCameraState: readCameraState(camera) });
    this.camera = camera;
  }

  protected override write(shot: CameraState, transformChanged: boolean, lensChanged: boolean): void {
    const camera = this.camera;

    if (transformChanged) {
      const p = shot.position;
      const weight = this._blendWeight();
      const lift = this._arc * 4 * weight * (1 - weight);
      // Craned up, the lens tilts down to keep what it looks at where it was in frame.
      const q = lift > 0.01 && shot.hasLookAtTarget ? this._crane(shot, lift) : shot.quaternion;

      camera.position.set(p[0], p[1] + lift, p[2]);
      camera.quaternion.set(q[0], q[1], q[2], q[3]);
    }

    if (lensChanged) {
      camera.fov = shot.fov;
      camera.near = shot.near;
      camera.far = shot.far;
    }
  }

  /**
   * The shot's rotation from `lift` higher up: turned by as much as the direction to its look-at target turns, so the
   * target stays where the shot framed it, off-center or not.
   * @returns The craned rotation.
   */
  private _crane(shot: CameraState, lift: number): [number, number, number, number] {
    const level = this._level;
    const craned = this._craned;

    placeAt(level, shot, 0);
    placeAt(craned, shot, lift);
    hardLookAt.update(level, shot.lookAtTarget);
    hardLookAt.update(craned, shot.lookAtTarget);

    // craned * conjugate(level) * shot
    const a = level.quaternion;
    const c = craned.quaternion;
    const s = shot.quaternion;
    const dx = a[3] * s[0] - a[0] * s[3] - a[1] * s[2] + a[2] * s[1];
    const dy = a[3] * s[1] + a[0] * s[2] - a[1] * s[3] - a[2] * s[0];
    const dz = a[3] * s[2] - a[0] * s[1] + a[1] * s[0] - a[2] * s[3];
    const dw = a[3] * s[3] + a[0] * s[0] + a[1] * s[1] + a[2] * s[2];
    const out = this._cranedRotation;

    out[0] = c[3] * dx + c[0] * dw + c[1] * dz - c[2] * dy;
    out[1] = c[3] * dy - c[0] * dz + c[1] * dw + c[2] * dx;
    out[2] = c[3] * dz + c[0] * dy - c[1] * dx + c[2] * dw;
    out[3] = c[3] * dw - c[0] * dx - c[1] * dy - c[2] * dz;

    return out;
  }

  /**
   * The weight of the blend under way, 0 at its start to 1 at its end, or 1 with none. A new blend sets how high it cranes.
   * @returns The blend's weight this frame.
   */
  private _blendWeight(): number {
    const transition = this.state.blend.transition;
    const definition = transition.definition;

    if (!transition.active || !definition) {
      this._blendTo = null;

      return 1;
    }

    if (transition.toName !== this._blendTo) {
      const to = transition.toName === null ? undefined : this.state.cameras.get(transition.toName)?.state.position;
      const from = transition.from.position;

      this._blendTo = transition.toName;
      this._arc = to ? Math.min(MAX_ARC, Math.hypot(to[0] - from[0], to[2] - from[2]) * ARC_PER_METRE) : 0;
    }

    if (definition.damping !== undefined) {
      return transition.progress;
    }

    return definition.time <= 0 ? 1 : definition.curve(Math.min(1, transition.elapsed / definition.time));
  }
}

function placeAt(out: CameraState, shot: CameraState, lift: number): void {
  out.position[0] = shot.position[0];
  out.position[1] = shot.position[1] + lift;
  out.position[2] = shot.position[2];
  out.referenceUp[0] = shot.referenceUp[0];
  out.referenceUp[1] = shot.referenceUp[1];
  out.referenceUp[2] = shot.referenceUp[2];
}

function readCameraState(camera: Camera3D): CameraState {
  const state = cameraState.create();
  const p = camera.position;
  const q = camera.quaternion;

  state.position[0] = p.x;
  state.position[1] = p.y;
  state.position[2] = p.z;
  state.quaternion[0] = q.x;
  state.quaternion[1] = q.y;
  state.quaternion[2] = q.z;
  state.quaternion[3] = q.w;
  state.fov = camera.fov;
  state.near = camera.near;
  state.far = camera.far;

  return state;
}
