# Robot from photos

`bun sim robot-from-photos` turns a few photos of the robot and three tape-measure numbers into
the simulator's model of its shape (requirement R-R3). The shape decides:

- **collisions**: with walls, the HIVE, elements and other robots. The collider is a stack of
  convex prisms, each the outline of a band of heights;
- **the rules**: LEAVE (wall contact), PARK (in the LOADING ZONE), crossing the centre line and
  the start checks. They all use the footprint outline;
- **what viewers draw**: the footprint in the replay viewer, and the OBJ mesh for 3D tools.

Everything else (motors, wheels, launchers, cameras) still comes from the base config the
generated config `extends`. Mass, inertia and drivetrain behaviour come from system
identification ([CALIBRATION.md](CALIBRATION.md)), not from pictures.

## Taking the photos

Three photos are enough: **top**, **front** and **left** (or right). A back or second side photo
adds detail and cross-checks the others.

| View | Where the camera is | How the robot appears |
|---|---|---|
| `top` | straight above the robot's centre | front at the top of the photo |
| `front` | in front, lens at the robot's mid-height | as you see it facing the robot |
| `back` | behind, at mid-height | as you see it facing its back |
| `left` | at its left side, at mid-height | its front on the photo's **left** |
| `right` | at its right side, at mid-height | its front on the photo's **right** |

- **Stand back and zoom in.** The tool assumes parallel projection. From 3 m with the zoom at 3x,
  the near and far edges of an 18 in robot differ by about 6%. From 60 cm they differ by 60%.
  Phones' 2x or 3x lenses help.
- **A plain backdrop that contrasts with the robot**: a bedsheet, a wall or poster board. The
  backdrop's colours are learned from the photo's border, so leave a margin around the robot and
  keep other objects out of the frame, or crop them away with `crop: [x0, y0, x1, y1]`.
- **The starting configuration** (everything folded as at the start of a match), matching the
  measured dimensions.
- **The top view**: from a ladder or a balcony, or with the robot on its back on the floor.
  This mirrors left and right, so flip the photo before using it.
- Lighting: even, without hard shadows on the backdrop. A shadow is "not backdrop" and gets carved
  in as robot.

Measure **length** (front to back), **width** (side to side) and **height** (floor to the highest
point), all to the outermost part. Each silhouette is stretched to these numbers, so the photos
need no scale reference.

## Running it

Copy `simulation/configs/robots/photos/TEMPLATE.yaml` next to the photos, fill it in, and run:

```sh
bun sim robot-from-photos configs/robots/photos/our-robot.yaml
```

It writes `our-robot.yaml` (the robot config), `our-robot.obj` and `our-robot-preview.png`, and prints:

```
our-robot: 17.5 x 17 x 15 in
  footprint  288 in^2 (97% of the 298 in^2 box), 6 corners
  collider   5 stacked prism(s): 0-3 in, 3-4.5 in, 4.5-9 in, 9-11 in, 11-15 in
  volume     1913 in^3 (43% of the bounding box)
  agreement  top 100%  front 100%  left 100%   (carved shape vs each photo's silhouette)
```

**Look at the preview.** Each row is a view: the photo with the silhouette the tool found
outlined in white, and next to it the carved shape seen from the same direction. A 3D view is in
the corner. If an outline is wrong, fix that view in one of three ways:
- a `crop` to cut the clutter out of the photo;
- a `background: "#rrggbb"` colour, or a `threshold` (colour distance 0–441, default automatic);
- a `mask:` image you paint yourself, the same size as the photo, white = robot.

Then use the generated config:

```sh
bun sim run MyAuto --robot configs/robots/photos/our-robot.yaml
bun sim batch MyIdea --robot configs/robots/photos/our-robot.yaml
```

## How it works, and its limits

1. **Segmentation.** k-means finds up to three backdrop colours in the photo's border. A pixel is
   robot when its colour is far from all of them; the cut-off is Otsu's threshold. Then only the
   largest connected blob is kept, and its holes are filled.
2. **Carving.** A grid of 0.25 in voxels fills the measured box. A voxel is kept when every
   silhouette shows robot along its line of sight. The result is the *visual hull*.
3. **Outputs.**
   - Layers of voxels with similar outlines are merged into at most six convex prisms.
   - The footprint is the convex hull of all of them, seen from above.
   - The mesh is the voxels' surface, with flat areas merged.

Limits:

- **The shape is convex inside each height band** (prisms), and the footprint is convex. A
  U-shaped intake opening is filled in. That is usually right for collisions with the wall and the
  HIVE, but too big for elements entering the intake. The intake model handles that separately.
- **The visual hull is at least as big as the robot.** Some spaces no photo can see into stay solid:
  - a concave pocket;
  - the space beside a narrow beam that sits behind a wider part in every view.
  More views (back, right) shave off more of these.
- **Mislabelled views are caught only where views overlap.** With top, front and left only, a
  mirrored side photo can carve a consistent but wrong shape. The tool then warns about
  agreement under 85% only when a second side or a back view contradicts it. That is why the
  preview is worth a look.
- **Perspective** makes the near side of the robot look bigger. Its error is roughly the robot's
  depth divided by the camera distance, so keep that ratio small.

The pipeline's tests (`simulation/tests/photos.test.ts`) render a known synthetic robot with
the simulator's camera renderer and check the result against it:
- the silhouettes match the truth at over 97% IoU;
- the visual hull contains the robot;
- the footprint is within 3% of the true outline;
- the mesh's enclosed volume equals the carved volume;
- a shorter shape lets the robot drive closer to the wall than its box would.
