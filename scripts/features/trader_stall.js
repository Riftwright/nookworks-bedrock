// The Wandering Trader's Nookworks goods (docs/spec/misc.md D7; Java's data villager_trade/wandering_trader/
// nookworks_goods.json): scripts can't add a trade, so the one Java adds among his uncommon ones is sold from a stall of
// his own instead: sneak and tap him with an empty hand. Each trader picks one of the goods the first time (Java's
// pick_one), for an emerald and its extra cost, five times. As in Java, not every trader has them (see STOCKED); one
// who hasn't opens his own screen.
import { world, system, ItemStack } from "@minecraft/server";
import { ActionFormData } from "@minecraft/server-ui";
import { give, tr, actionbar, safe, itemName } from "../lib/util.js";

export const GOODS = [
  { item: "nookworks:dice", count: 1, extra: 2 }, { item: "nookworks:brown_rice", count: 4, extra: 1 },
  { item: "nookworks:corn_kernels", count: 4, extra: 1 }, { item: "nookworks:onion", count: 2, extra: 1 },
  { item: "nookworks:sconce", count: 1, extra: 2 }, { item: "nookworks:oil_lamp", count: 1, extra: 2 },
  { item: "nookworks:rare_seed", count: 1, extra: 6 }, { item: "nookworks:glazed_flower_pot", count: 1, extra: 2 },
];
export const MAX_USES = 5;
const TRADER = "minecraft:wandering_trader";
const EMERALD = "minecraft:emerald";
// Java adds the goods to the trader's uncommon trades, two of which he offers: with vanilla's sixteen there, one trader
// in 2/17 has them
export const STOCKED = 2 / 17;
/** A number in [0, 1) that stays the same for one trader (his id, hashed), so whether he has the goods doesn't change. */
export function rollOf(id) {
  let h = 0x811c9dc5;
  for (const ch of String(id)) h = Math.imul(h ^ ch.charCodeAt(0), 0x01000193);
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 2 ** 32;
}
/** Whether the trader sells our goods (read only, so it can be asked in a before-event). */
export const stocks = (trader) => !!trader.getDynamicProperty("nw_offer") || rollOf(trader.id) < STOCKED;
/** Java's rewardTradeXp: 3 to 6 experience at the trader, half a block up; an orb a point, as elsewhere in the pack. */
export function tradeXp(trader, rand = Math.random) {
  const n = 3 + Math.floor(rand() * 4), l = trader.location;
  for (let i = 0; i < n; i++) trader.dimension.spawnEntity("minecraft:xp_orb", { x: l.x, y: l.y + 0.5, z: l.z });
  return n;
}

/** The trader's offer, picked the first time it is asked for: { item, count, price, left }. */
export function offerOf(trader, rand = Math.random) {
  const raw = trader.getDynamicProperty("nw_offer");
  if (raw) return JSON.parse(raw);
  const g = GOODS[Math.floor(rand() * GOODS.length)];
  const offer = { item: g.item, count: g.count, price: 1 + g.extra, left: MAX_USES };
  trader.setDynamicProperty("nw_offer", JSON.stringify(offer));
  return offer;
}
function emeralds(inv) {
  let n = 0;
  for (let i = 0; i < inv.size; i++) if (inv.getItem(i)?.typeId === EMERALD) n += inv.getItem(i).amount;
  return n;
}
function takeEmeralds(inv, n) {
  for (let i = 0; i < inv.size && n > 0; i++) {
    const s = inv.getItem(i);
    if (s?.typeId !== EMERALD) continue;
    const k = Math.min(n, s.amount);
    n -= k;
    if (k === s.amount) inv.setItem(i, undefined);
    else {
      s.amount -= k;
      inv.setItem(i, s);
    }
  }
}
/** Buys the trader's offer for the player: true if sold. */
export function buy(trader, player) {
  const offer = offerOf(trader);
  const inv = player.getComponent("minecraft:inventory")?.container;
  if (!inv || offer.left <= 0 || emeralds(inv) < offer.price) return false;
  takeEmeralds(inv, offer.price);
  give(player, new ItemStack(offer.item, offer.count));
  offer.left--;
  trader.setDynamicProperty("nw_offer", JSON.stringify(offer));
  return true;
}
const nameOf = (id) => {
  try {
    return { translate: new ItemStack(id, 1).localizationKey };
  } catch {
    return itemName(id);
  }
};
async function showStall(trader, player) {
  const offer = offerOf(trader);
  const f = new ActionFormData()
    .title({ rawtext: [tr("nookworks.bedrock.trader_stall")] })
    .body({ rawtext: [tr("nookworks.bedrock.trader_stall.offer", { rawtext: [nameOf(offer.item)] }, offer.count, offer.price, offer.left)] })
    .button({ rawtext: [tr("nookworks.bedrock.trader_stall.buy")] });
  const r = await f.show(player);
  if (r.canceled || r.selection !== 0 || !trader.isValid) return;
  if (buy(trader, player)) {
    trader.dimension.playSound("mob.wanderingtrader.yes", trader.location);
    tradeXp(trader);
  } else {
    trader.dimension.playSound("mob.wanderingtrader.no", trader.location);
    actionbar(player, tr(offerOf(trader).left <= 0 ? "nookworks.bedrock.trader_stall.sold_out" : "nookworks.bedrock.trader_stall.no_emeralds"));
  }
}
world.beforeEvents.playerInteractWithEntity.subscribe((e) => {
  if (e.target.typeId !== TRADER || !e.player.isSneaking || e.itemStack || !stocks(e.target)) return;
  e.cancel = true;
  const { target, player } = e;
  system.run(safe(() => showStall(target, player), "trader stall"));
});
