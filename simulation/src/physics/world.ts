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

  /** `field: false` builds only a large empty floor (shop-floor tests such as system identification). */
  constructor(
    readonly dt: number,
    field = true,
  ) {
    this.world = new RAPIER.World({ x: 0, y: 0, z: -9.81 });
    this.world.timestep = dt;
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
    return { id, kind, body, radius };
  }

  removeBody(b: RAPIER.RigidBody): void {
    this.world.removeRigidBody(b);
  }

  step(): void {
    this.world.step();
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
