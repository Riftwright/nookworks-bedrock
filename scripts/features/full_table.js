// A table laid (Java furniture/FullTable): sitting down at a seat beside a table (a desk, and every desk joined to it -
// a long table) whose Plates hold four different dishes or more is the pack's quest full_table, for who sat down.
import { DIRS, add, blockAt } from "../lib/util.js";
import { plateData, PLATE } from "./kitchen_serve.js";
import { quest } from "../lib/moments.js";

export const DISHES = 4;
const MOST_DESKS = 64; // a hall of tables end to end is looked at no further
const SIDES = ["north", "east", "south", "west"];
const isDesk = (b) => !!b && /^nookworks:\w+_desk$/.test(b.typeId);

/** How many different dishes the plates on the table beside the seat at `seat` hold (none with no table). */
export function dishesBeside(dim, seat) {
  const open = [], seen = new Set(), dishes = new Set();
  const look = (p) => {
    const k = `${p.x},${p.y},${p.z}`;
    if (!seen.has(k) && isDesk(blockAt(dim, p))) seen.add(k), open.push(p);
  };
  for (const s of SIDES) look(add(seat, DIRS[s]));
  let looked = 0;
  while (open.length && looked++ < MOST_DESKS) {
    const desk = open.shift();
    const plate = blockAt(dim, add(desk, DIRS.up));
    const food = plate?.typeId === PLATE ? plateData(plate).food : null;
    if (food) dishes.add(food.id);
    for (const s of SIDES) look(add(desk, DIRS[s]));
  }
  return dishes.size;
}

/** `player` sat down on the seat `block`. */
export function satAt(block, player) {
  if (dishesBeside(block.dimension, block.location) >= DISHES) quest(player, "full_table");
}
