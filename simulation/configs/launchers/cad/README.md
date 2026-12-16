# Launcher CAD

Onshape exports (3MF) of the team's launchers, for the launcher design simulator (`/launcher`).
A design file in `configs/launchers/` names its CAD file relative to itself, e.g.
`cad: { file: cad/PollenLauncherV1.3mf }`.

| File | Launcher |
| --- | --- |
| `PollenLauncherV1.3mf` | POLLEN launcher |
| `PollenLauncherRollerV1.3mf` | POLLEN launcher with roller |
| `PollenNectarLauncherV1.3mf` | combined POLLEN and NECTAR launcher |

The CAD loader (`src/cad/load.ts`) reads .glb/.gltf and STL so far; 3MF support is still to be added.
