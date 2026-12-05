// Which of our connecting blocks join which neighbours (states north/east/south/west/up/down, port_<dir>).
import { connects, changed } from "./connect.js";
import { holders, CABLE } from "../lib/energy.js";
import { PIPES, pipeJoins, setJoinRefresher } from "../lib/fluids.js";
import { OPPOSITE, facing } from "../lib/util.js";
import { DATA } from "../generated/data.js";
import { isFlue, isChimneyPart } from "./ventilation.js";
import { sideSetting } from "./wrench.js";

const SIX = ["north", "east", "south", "west", "up", "down"];

connects("energy_cable", (b, d, nb) => !!nb && (nb.typeId === CABLE || holders.has(nb.typeId)), SIX);
// pipes join their own family (a side the Wrench switched off joins nothing) and what takes or gives their liquid
connects(["copper_pipe", "experience_pipe", "mercury_pipe"], (b, d, nb) => pipeJoins(b, d, nb), SIX);

/** Whether the side of `b` facing `dir` was parted with the Wrench (a duct's own sides: connect.js's sideOverrides). */
const parted = (b, dir) => sideSetting(b, dir) === "off";
/** Java DuctBlock.joins: a duct joins ducts and chimneys on any side, a flue only at its top or bottom (its sides are
 *  walled), the collar on top of a Range Hood under it, the back of a Ventilation Fan, a Barter Terminal; not where the
 *  block beside it has parted that side. */
export function ductJoins(b, d, nb) {
  if (!nb || parted(nb, OPPOSITE[d])) return false;
  const t = nb.typeId;
  if (isFlue(t)) return d === "up" || d === "down";
  if (t === "nookworks:duct" || isChimneyPart(t)) return true;
  if (t === "nookworks:range_hood") return d === "down";
  if (t === "nookworks:ventilation_fan") return facing(nb) === d;
  return t === "nookworks:barter_terminal";
}
connects("duct", ductJoins, SIX);
// the Absorption Pad's risers: an Experience Pipe joined beside or above it
connects("absorption_pad", (b, d, nb) => !!nb && nb.typeId === "nookworks:experience_pipe" && pipeJoins(nb, OPPOSITE[d], b), ["north", "east", "south", "west", "up"]);
setJoinRefresher(changed);

// desks join their own kind on four sides
const desks = Object.keys(DATA.blockStates).filter((k) => k.endsWith("_desk"));
connects(desks, (b, d, nb) => !!nb && nb.typeId === b.typeId);

// chimneys (Java ChimneyBlock.shaped): a collar on a side where a Duct joins it; a top (cap and pot) when nothing of a
// chimney - a flue too - is above
for (const c of ["chimney", "stone_brick_chimney", "nether_brick_chimney", "cobblestone_chimney"])
  connects(c, (b, d, nb) => nb?.typeId === "nookworks:duct" && !parted(nb, OPPOSITE[d]), ["north", "east", "south", "west"],
    (b) => ({ top: !isChimneyPart(b.above()?.typeId) }));

// machine pipe flanges: a port where a pipe joins it (or a cable meets it)
const ported = Object.entries(DATA.blockStates).filter(([, v]) => Object.keys(v.props).some((p) => p.startsWith("port_"))).map(([k, v]) => [k, Object.keys(v.props).filter((p) => p.startsWith("port_"))]);
for (const [b, ports] of ported) {
  const dirs = ports.map((p) => p.slice(5));
  connects(b, () => undefined, [], (blk) => {
    const out = {};
    for (const d of dirs) {
      const nb = blk.dimension.getBlock({ x: blk.location.x + ({ east: 1, west: -1 }[d] ?? 0), y: blk.location.y + ({ up: 1, down: -1 }[d] ?? 0), z: blk.location.z + ({ south: 1, north: -1 }[d] ?? 0) });
      out[`port_${d}`] = !!nb && ((PIPES.has(nb.typeId) && pipeJoins(nb, OPPOSITE[d], blk)) || nb.typeId === CABLE);
    }
    return out;
  });
}
