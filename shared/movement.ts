import { MOVE, TICK_DT } from './constants';
import type { World } from './collision';

/** Flat, serialisable player state. */
export interface PlayerState {
  x: number; y: number; z: number; // feet centre
  vx: number; vy: number; vz: number;
  yaw: number; pitch: number; // radians
  onGround: boolean;
  crouched: boolean;
  jumpHeld: boolean; // jump must be re-pressed (no auto-hop)
}

/** One tick of player input. forward/side in [-1, 1]. */
export interface UserCmd {
  forward: number;
  side: number;
  yaw: number;
  pitch: number;
  jump: boolean;
  crouch: boolean;
  walk: boolean;
  // combat
  fire: boolean;
  reload: boolean;
  scope: boolean; // scope wanted (only honoured by scoped weapons)
  use: boolean; // plant / defuse key held
  slot: number; // wanted inventory slot: 0 primary, 1 secondary, 2 melee
  /** Server time (in ticks) the shooter was seeing when this command was made; used for lag compensation. */
  viewTick: number;
}

export function createPlayer(x = 0, y = 0, z = 0, yaw = 0): PlayerState {
  return { x, y, z, vx: 0, vy: 0, vz: 0, yaw, pitch: 0, onGround: true, crouched: false, jumpHeld: false };
}

export function emptyCmd(yaw = 0, pitch = 0): UserCmd {
  return {
    forward: 0, side: 0, yaw, pitch, jump: false, crouch: false, walk: false,
    fire: false, reload: false, scope: false, use: false, slot: 0, viewTick: 0,
  };
}

export const playerHeight = (p: PlayerState) => (p.crouched ? MOVE.crouchHeight : MOVE.standHeight);
export const eyeHeight = (p: PlayerState) => (p.crouched ? MOVE.crouchEye : MOVE.standEye);
export const horizontalSpeed = (p: PlayerState) => Math.hypot(p.vx, p.vz);

/** Advance one player by one fixed tick. Deterministic: same state + cmd + world => same result. */
export function stepPlayer(p: PlayerState, cmd: UserCmd, world: World, maxSpeed: number = MOVE.maxSpeed): void {
  const dt = TICK_DT;
  p.yaw = cmd.yaw;
  p.pitch = cmd.pitch;

  updateGround(p, world);
  updateDuck(p, cmd, world);

  if (cmd.jump && p.onGround && !p.jumpHeld) {
    p.vy = MOVE.jumpVelocity;
    p.onGround = false;
  }
  p.jumpHeld = cmd.jump;

  // Wish direction: forward = (-sin, -cos), right = (cos, -sin)
  const sy = Math.sin(p.yaw), cy = Math.cos(p.yaw);
  const wx = -sy * cmd.forward + cy * cmd.side;
  const wz = -cy * cmd.forward - sy * cmd.side;
  const wishLen = Math.hypot(wx, wz);
  let cap = maxSpeed;
  if (p.crouched && p.onGround) cap *= MOVE.crouchFactor;
  else if (cmd.walk) cap *= MOVE.walkFactor;
  let wdx = 0, wdz = 0, wishSpeed = 0;
  if (wishLen > 1e-4) {
    wdx = wx / wishLen;
    wdz = wz / wishLen;
    wishSpeed = Math.min(wishLen, 1) * cap;
  }

  if (p.onGround) {
    applyFriction(p, dt);
    accelerate(p, wdx, wdz, wishSpeed, wishSpeed, MOVE.accelerate, dt);
    p.vy = 0;
    groundMove(p, world, dt);
  } else {
    p.vy -= MOVE.gravity * dt * 0.5;
    accelerate(p, wdx, wdz, Math.min(wishSpeed, MOVE.airSpeedCap), wishSpeed, MOVE.airAccelerate, dt);
    airMove(p, world, dt);
  }

  clampVelocity(p);
}

function clampVelocity(p: PlayerState): void {
  const m = MOVE.maxVelocity;
  p.vx = Math.max(-m, Math.min(m, p.vx));
  p.vy = Math.max(-m, Math.min(m, p.vy));
  p.vz = Math.max(-m, Math.min(m, p.vz));
}

function updateGround(p: PlayerState, world: World): void {
  if (p.vy > MOVE.groundMaxRiseSpeed) {
    p.onGround = false;
    return;
  }
  const d = world.sweep(p.x, p.y, p.z, MOVE.halfWidth, playerHeight(p), 1, -MOVE.groundProbe);
  p.onGround = d > -MOVE.groundProbe;
}

function updateDuck(p: PlayerState, cmd: UserCmd, world: World): void {
  const diff = MOVE.standHeight - MOVE.crouchHeight;
  if (cmd.crouch && !p.crouched) {
    p.crouched = true;
    if (!p.onGround) p.y += diff; // in the air the legs tuck up: the head stays put (crouch-jumping)
  } else if (!cmd.crouch && p.crouched) {
    if (p.onGround) {
      if (!world.intersects(p.x, p.y, p.z, MOVE.halfWidth, MOVE.standHeight)) p.crouched = false;
    } else if (!world.intersects(p.x, p.y - diff, p.z, MOVE.halfWidth, MOVE.standHeight)) {
      p.y -= diff;
      p.crouched = false;
    }
  }
}

function applyFriction(p: PlayerState, dt: number): void {
  const speed = Math.hypot(p.vx, p.vz);
  if (speed < 0.1) {
    p.vx = 0;
    p.vz = 0;
    return;
  }
  const control = speed < MOVE.stopSpeed ? MOVE.stopSpeed : speed;
  const drop = control * MOVE.friction * dt;
  const scale = Math.max(speed - drop, 0) / speed;
  p.vx *= scale;
  p.vz *= scale;
}

/** Source-style accelerate. `projSpeed` is the speed used for the current-speed projection. */
function accelerate(
  p: PlayerState, dx: number, dz: number,
  projSpeed: number, fullSpeed: number, accel: number, dt: number,
): void {
  if (fullSpeed <= 0) return;
  const current = p.vx * dx + p.vz * dz;
  const addSpeed = projSpeed - current;
  if (addSpeed <= 0) return;
  const accelSpeed = Math.min(accel * fullSpeed * dt, addSpeed);
  p.vx += accelSpeed * dx;
  p.vz += accelSpeed * dz;
}

function groundMove(p: PlayerState, world: World, dt: number): void {
  const hw = MOVE.halfWidth, h = playerHeight(p), step = MOVE.stepHeight;
  const sx = p.x, sy = p.y, sz = p.z;
  const dx = p.vx * dt, dz = p.vz * dt;

  // 1) direct move
  const ax = world.sweep(sx, sy, sz, hw, h, 0, dx);
  const nx = sx + ax;
  const az = world.sweep(nx, sy, sz, hw, h, 2, dz);
  const nz = sz + az;
  const blockedX = ax !== dx, blockedZ = az !== dz;

  let fx = nx, fy = sy, fz = nz;
  let vxBlocked = blockedX, vzBlocked = blockedZ;

  // 2) if blocked, try stepping up and over (stairs, small ledges)
  if (blockedX || blockedZ) {
    const up = world.sweep(sx, sy, sz, hw, h, 1, step);
    if (up > 0) {
      const uy = sy + up;
      const bx = world.sweep(sx, uy, sz, hw, h, 0, dx);
      const tx = sx + bx;
      const bz = world.sweep(tx, uy, sz, hw, h, 2, dz);
      const tz = sz + bz;
      const down = world.sweep(tx, uy, tz, hw, h, 1, -up);
      const landed = down !== -up;
      const directDist = (nx - sx) ** 2 + (nz - sz) ** 2;
      const stepDist = (tx - sx) ** 2 + (tz - sz) ** 2;
      if (landed && stepDist > directDist + 1e-6) {
        fx = tx; fy = uy + down; fz = tz;
        vxBlocked = bx !== dx;
        vzBlocked = bz !== dz;
      }
    }
  }

  p.x = fx; p.y = fy; p.z = fz;
  if (vxBlocked) p.vx = 0;
  if (vzBlocked) p.vz = 0;

  // 3) stay glued to the ground when walking down stairs / small drops
  const drop = world.sweep(p.x, p.y, p.z, hw, h, 1, -step);
  if (drop > -step) {
    p.y += drop;
    p.onGround = true;
  } else {
    p.onGround = false; // walked off a ledge
  }
}

function airMove(p: PlayerState, world: World, dt: number): void {
  const hw = MOVE.halfWidth, h = playerHeight(p);
  const dx = p.vx * dt, dz = p.vz * dt, dy = p.vy * dt;

  const ax = world.sweep(p.x, p.y, p.z, hw, h, 0, dx);
  p.x += ax;
  if (ax !== dx) p.vx = 0;
  const az = world.sweep(p.x, p.y, p.z, hw, h, 2, dz);
  p.z += az;
  if (az !== dz) p.vz = 0;
  const ay = world.sweep(p.x, p.y, p.z, hw, h, 1, dy);
  p.y += ay;
  if (ay !== dy) {
    if (dy < 0) p.onGround = true; // landed
    p.vy = 0;
  }
  if (!p.onGround) p.vy -= MOVE.gravity * dt * 0.5;
}
