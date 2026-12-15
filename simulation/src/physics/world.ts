/**
 * Rapier 3D world: field floor, perimeter, FLOWERs, HIVE frame legs, robots and scoring elements.
 *
 * Robots are planar rigid bodies (translation in x/y, rotation about z only) whose velocity the
 * drivetrain model sets each step; Rapier resolves contacts with walls, field elements, balls and
 * other robots. Balls are free 3D spheres.
 */
import RAPIER from "@dimforge/rapier3d-compat";
import { FIELD, FLOWER, HIVE, flowerAxis, m, ELEMENT, type ElementKind } from "../field/spec.ts";

let ready: Promise<void> | null = null;
export function initPhysics(): Promise<void> {
  if (!ready) ready = RAPIER.init();
  return ready;
}

export { RAPIER };

export const GROUPS = {
  // collision groups: membership << 16 | filter
  field: 0x0001,
  robot: 0x0002,
  ball: 0x0004,
};
const grp = (member: number, filter: number) => (member << 16) | filter;

export interface BallBody {
  id: number;
  kind: ElementKind;
  body: RAPIER.RigidBody;
  radius: number;
}

export class PhysicsWorld {
  readonly world: RAPIER.World;
  /** Collider handles of field structures, by role (for contact queries). */
  readonly hiveLegHandles = new Set<number>();
  readonly flowerHandles = new Set<number>();
  readonly wallHandles = new Set<number>();
  /** Ball bodies on the field and their radii. */
  private readonly balls = new Map<RAPIER.RigidBody, number>();
  private readonly hasField: boolean;
  private readonly robots: RAPIER.RigidBody[] = [];

  /** `field: false` builds only a large empty floor (shop-floor tests such as system identification). */
  constructor(
    readonly dt: number,
    field = true,
  ) {
    this.world = new RAPIER.World({ x: 0, y: 0, z: -9.81 });
    this.world.timestep = dt;
    // POLLEN and NECTAR are hard plastic: they must not squish. Rapier's default contact stiffness
    // (30 Hz) let a 10 kg robot press a 25 g ball 30-45 mm into another ball or into the robot
    // (a POLLEN is 71 mm across); at 120 Hz it is under 5 mm. Much stiffer (1000 Hz) is unstable.
    this.world.integrationParameters.contact_natural_frequency = 120;
    this.hasField = field;
    if (field) this.buildField();
    else this.fixed(RAPIER.ColliderDesc.cuboid(50, 50, 0.05).setTranslation(0, 0, -0.05).setFriction(0.9).setRestitution(0.3));
  }

  private fixed(desc: RAPIER.ColliderDesc, set?: Set<number>): RAPIER.Collider {
    desc.setCollisionGroups(grp(GROUPS.field, GROUPS.robot | GROUPS.ball));
    const c = this.world.createCollider(desc);
    set?.add(c.handle);
    return c;
  }

  private buildField(): void {
    const half = m(FIELD.halfIn);
    const wallH = m(FIELD.wallHeightIn);
    const t = 0.05;
    // floor: top surface at z = 0
    this.fixed(RAPIER.ColliderDesc.cuboid(half + 0.5, half + 0.5, 0.05).setTranslation(0, 0, -0.05).setFriction(0.9).setRestitution(0.3));
    // walls: inner faces at +-72 in
    const walls: [number, number, number, number][] = [
      [half + t, 0, t, half + 2 * t],
      [-half - t, 0, t, half + 2 * t],
      [0, half + t, half + 2 * t, t],
      [0, -half - t, half + 2 * t, t],
    ];
    for (const [x, y, hx, hy] of walls)
      this.fixed(RAPIER.ColliderDesc.cuboid(hx, hy, wallH / 2).setTranslation(x, y, wallH / 2).setFriction(0.3).setRestitution(0.4), this.wallHandles);
    // flowers: vertical cylinders against the wall (footprint estimated)
    for (let i = 0; i < FLOWER.positions.length; i++) {
      const a = flowerAxis(i);
      const r = m(FLOWER.footprintRadiusIn);
      const h = m(FLOWER.topHeightIn);
      this.fixed(
        RAPIER.ColliderDesc.cylinder(h / 2, r)
          .setRotation({ w: Math.SQRT1_2, x: Math.SQRT1_2, y: 0, z: 0 })
          .setTranslation(m(a.x), m(a.y), h / 2)
          .setFriction(0.4),
        this.flowerHandles,
      );
    }
    // HIVE frame: two A-frames at x = +-width/2, legs from base corners (y = +-depth/2) to the pivot apex
    const hx = m(HIVE.frameWidthIn / 2);
    const hy = m(HIVE.frameDepthIn / 2);
    const apex = m(HIVE.pivotHeightIn + 2);
    const r = m(HIVE.legTubeIn / 2);
    for (const sx of [-1, 1])
      for (const sy of [-1, 1]) {
        const x = sx * hx;
        const y0 = sy * hy;
        const len = Math.hypot(y0, apex);
        // capsule axis is local +y; rotate it about x to point from the base (y0, 0) to the apex (0, apex)
        const q = quatX(Math.atan2(apex, -y0));
        this.fixed(
          RAPIER.ColliderDesc.capsule(len / 2, r)
            .setRotation(q)
            .setTranslation(x, y0 / 2, apex / 2)
            .setFriction(0.3),
          this.hiveLegHandles,
        );
      }
  }

  /** Creates a planar robot body. Returns the body. */
  /**
   * The robot: a box, or stacked convex prisms (metres, robot frame, z up from the floor) within
   * the same height.
   */
  addRobot(
    x: number, y: number, yaw: number, length: number, width: number, height: number, mass: number, yawInertia: number,
    prisms?: { zLo: number; zHi: number; poly: [number, number][] }[],
  ): RAPIER.RigidBody {
    const clearance = 0.01;
    const body = this.world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(x, y, clearance + height / 2)
        .setRotation(quatZ(yaw))
        .enabledRotations(false, false, true)
        .enabledTranslations(true, true, false)
        .setCanSleep(false)
        .setLinearDamping(0)
        .setAngularDamping(0),
    );
    const shapes: RAPIER.ColliderDesc[] = [];
    if (prisms?.length) {
      for (const p of prisms) {
        // body origin at mid-height
        const pts = new Float32Array(p.poly.length * 6);
        p.poly.forEach(([px, py], i) => pts.set([px, py, p.zLo - height / 2, px, py, p.zHi - height / 2], 6 * i));
        const d = RAPIER.ColliderDesc.convexHull(pts);
        if (!d) throw new Error("robot shape: a prism is degenerate (flat or a line)");
        shapes.push(d);
      }
    } else shapes.push(RAPIER.ColliderDesc.cuboid(length / 2, width / 2, height / 2));
    shapes.forEach((desc, i) => {
      // the first part carries the whole robot's mass and inertia; the others are massless
      if (i === 0) desc.setMassProperties(mass, { x: 0, y: 0, z: 0 }, { x: yawInertia, y: yawInertia, z: yawInertia }, { w: 1, x: 0, y: 0, z: 0 });
      else desc.setDensity(0);
      desc
        .setFriction(0.2)
        .setRestitution(0.1)
        .setCollisionGroups(grp(GROUPS.robot, GROUPS.field | GROUPS.robot | GROUPS.ball))
        .setActiveEvents(RAPIER.ActiveEvents.COLLISION_EVENTS);
      this.world.createCollider(desc, body);
    });
    this.robots.push(body);
    return body;
  }

  addBall(id: number, kind: ElementKind, x: number, y: number, z: number, vx = 0, vy = 0, vz = 0): BallBody {
    const spec = ELEMENT[kind];
    const radius = m(spec.diaIn) / 2;
    const body = this.world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(x, y, Math.max(z, radius))
        .setLinvel(vx, vy, vz)
        .setLinearDamping(0.35)
        .setAngularDamping(1.5)
        .setCcdEnabled(Math.hypot(vx, vy, vz) > 3),
    );
    this.world.createCollider(
      RAPIER.ColliderDesc.ball(radius)
        .setMass(spec.massKg)
        .setFriction(0.6)
        .setRestitution(0.45)
        .setCollisionGroups(grp(GROUPS.ball, GROUPS.field | GROUPS.robot | GROUPS.ball)),
      body,
    );
    this.balls.set(body, radius);
    return { id, kind, body, radius };
  }

  removeBody(b: RAPIER.RigidBody): void {
    this.balls.delete(b);
    this.world.removeRigidBody(b);
  }

  step(): void {
    this.world.step();
    if (this.hasField) this.keepBallsInField();
  }

  /**
   * A ball the robot pins against a perimeter wall is pressed into it (up to 20 mm) by the solver,
   * as the ball is so much lighter than the robot, and the balls behind it into each other. The
   * balls are hard plastic and the walls don't move: put such a ball back against the wall's face
   * (no speed into the wall) and push apart the balls overlapping near it, a few rounds, so the
   * pile is as hard as the real one; the robot then meets the balls there.
   */
  private keepBallsInField(): void {
    const half = m(FIELD.halfIn);
    const wallTop = m(FIELD.wallHeightIn);
    const clamp = (b: RAPIER.RigidBody, r: number, p: { x: number; y: number; z: number }): boolean => {
      const lim = half - r;
      if (Math.abs(p.x) <= lim && Math.abs(p.y) <= lim) return false;
      const v = b.linvel();
      b.setLinvel({ x: Math.abs(p.x) > lim && v.x * p.x > 0 ? 0 : v.x, y: Math.abs(p.y) > lim && v.y * p.y > 0 ? 0 : v.y, z: v.z }, true);
      p.x = Math.max(-lim, Math.min(lim, p.x));
      p.y = Math.max(-lim, Math.min(lim, p.y));
      return true;
    };
    const low: { b: RAPIER.RigidBody; r: number; p: { x: number; y: number; z: number }; moved: boolean }[] = [];
    let any = false;
    for (const [b, r] of this.balls) {
      const t = b.translation();
      if (t.z > wallTop + r) continue;
      const e = { b, r, p: { x: t.x, y: t.y, z: t.z }, moved: false };
      if (clamp(b, r, e.p)) e.moved = any = true;
      low.push(e);
    }
    if (!any) return;
    for (let round = 0; round < 4; round++) {
      let changed = false;
      for (let i = 0; i < low.length; i++)
        for (let j = i + 1; j < low.length; j++) {
          const a = low[i]!;
          const c = low[j]!;
          const dx = c.p.x - a.p.x;
          const dy = c.p.y - a.p.y;
          const dz = c.p.z - a.p.z;
          const d = Math.hypot(dx, dy, dz);
          const pen = a.r + c.r - d;
          if (pen < 0.002 || d < 1e-9) continue;
          const k = pen / 2 / d;
          a.p.x -= dx * k; a.p.y -= dy * k; a.p.z -= dz * k;
          c.p.x += dx * k; c.p.y += dy * k; c.p.z += dz * k;
          a.p.z = Math.max(a.p.z, a.r);
          c.p.z = Math.max(c.p.z, c.r);
          clamp(a.b, a.r, a.p);
          clamp(c.b, c.r, c.p);
          a.moved = c.moved = changed = true;
        }
      if (!changed) break;
    }
    for (const e of low) if (e.moved) e.b.setTranslation(e.p, true);
    // the pile doesn't give: a robot pressing into a ball of it stops there
    for (const robot of this.robots) {
      for (let k = 0; k < robot.numColliders(); k++) {
        const col = robot.collider(k);
        for (const e of low) {
          if (!e.moved) continue;
          const shape = this.ballShape(e.r);
          const c = shape.contactShape(e.p, { w: 1, x: 0, y: 0, z: 0 }, col.shape, col.translation(), col.rotation(), 0);
          if (!c || c.distance > -0.002) continue;
          const n = c.normal1; // out of the ball, toward the robot
          const nl = Math.hypot(n.x, n.y) || 1;
          const nx = n.x / nl;
          const ny = n.y / nl;
          const pen = -c.distance;
          const rp = robot.translation();
          robot.setTranslation({ x: rp.x + nx * pen, y: rp.y + ny * pen, z: rp.z }, true);
          const v = robot.linvel();
          const into = v.x * nx + v.y * ny;
          if (into < 0) robot.setLinvel({ x: v.x - into * nx, y: v.y - into * ny, z: v.z }, true);
        }
      }
    }
  }

  private readonly ballShapes = new Map<number, RAPIER.Ball>();
  private ballShape(r: number): RAPIER.Ball {
    let s = this.ballShapes.get(r);
    if (!s) this.ballShapes.set(r, (s = new RAPIER.Ball(r)));
    return s;
  }

  /** Is any collider of `body` touching a collider in `set`? */
  touching(body: RAPIER.RigidBody, set: Set<number>): boolean {
    const c = body.collider(0);
    let hit = false;
    this.world.contactPairsWith(c, (other) => {
      if (hit || !set.has(other.handle)) return;
      this.world.contactPair(c, other, (manifold) => {
        if (manifold.numContacts() > 0 && manifold.contactDist(0) < 0.002) hit = true;
      });
    });
    return hit;
  }

  free(): void {
    this.world.free();
  }
}

export function quatZ(yaw: number): { w: number; x: number; y: number; z: number } {
  return { w: Math.cos(yaw / 2), x: 0, y: 0, z: Math.sin(yaw / 2) };
}

function quatX(a: number): { w: number; x: number; y: number; z: number } {
  return { w: Math.cos(a / 2), x: Math.sin(a / 2), y: 0, z: 0 };
}

/** Yaw of a Rapier rotation (robots only rotate about z). */
export function yawOf(q: { w: number; x: number; y: number; z: number }): number {
  return 2 * Math.atan2(q.z, q.w);
}
