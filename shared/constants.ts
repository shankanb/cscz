// Units follow Source-engine conventions (1 unit ~ 1 inch) so familiar numbers apply.
// Axes: +X east, +Y up, +Z south. yaw 0 looks north (-Z); positive yaw turns left.

export const TICK_RATE = 64;
export const TICK_DT = 1 / TICK_RATE;

export const MOVE = {
  gravity: 800,
  maxSpeed: 290, // base run speed (knife); weapons will scale this later
  walkFactor: 0.52,
  crouchFactor: 0.34,
  accelerate: 5.5,
  airAccelerate: 10,
  airSpeedCap: 30, // wishspeed cap used for the air-accelerate projection (enables air strafing)
  friction: 5.2,
  stopSpeed: 75,
  jumpVelocity: 301.993,
  stepHeight: 18,
  groundProbe: 2,
  groundMaxRiseSpeed: 140, // moving up faster than this means "not on ground"
  maxVelocity: 3500,
  halfWidth: 16,
  standHeight: 72,
  crouchHeight: 54,
  standEye: 64,
  crouchEye: 46,
} as const;
