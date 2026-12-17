import guide from '../../../content/guide.public.json' with { type: 'json' };
import type { BotReply } from './blocks.ts';
import type { Guide } from './guide.ts';

// Only complete, public guide questions belong here. No account data or guesses
// about what "that one" means. Both the browser and server use this same list.
const answers: [string, RegExp, string][] = [
  ['start', /^(?:(?:what is|whats) (?:this|the) game (?:all )?about|what do (?:i|you) do in this game|(?:can you )?tell me (?:about (?:this|the) game|what this game is (?:all )?about)|(?:can you )?explain this game|whats the goal of this game|(?:what is|whats) sleep pets and chop trees(?: all)?(?: about)?)$/,
    "You collect pets, chop trees, and grow your own ranch. Your pets earn cash while you explore and unlock new areas."],
  ['start', /^how (?:do i|can i|to) (?:earn|make|get) (?:more )?(?:cash|money)$/,
    "Place your pets inside your ranch. They'll earn cash automatically while they're there."],
  ['tutorial', /^(?:how (?:do i|can i|to) (?:play(?: this game)?|get started|start playing)|what (?:do|should) i do first)$/,
    "Start by claiming both welcome gifts in Rewards. Then buy a Dart Pistol and head to the Grassland for your first pet."],
  ['tutorial', /^how (?:do i|can i|to) claim (?:my |the )?(?:welcome gifts|rewards)$/,
    "Open Rewards, then Missions. Claim your cash and wood separately."],
  ['tutorial', /^(?:where|how) (?:do i|can i|to) (?:buy|get|find) (?:a |the |my )?(?:first )?(?:dart pistol|gun)$/,
    "Open Guns at the Weapon Store. You can buy the Dart Pistol there for five thousand cash."],
  ['tutorial', /^how much (?:is (?:the |a )?dart pistol|does (?:the |a )?dart pistol cost)$/,
    "The Dart Pistol costs five thousand cash. You'll find it under Guns at the Weapon Store."],
  ['tutorial', /^how (?:do i|can i|to) replay (?:the )?tutorial$/,
    "Once you've finished the tutorial, open Settings and choose Replay. You won't get the completion reward twice."],
  ['capture', /^how (?:do i|can i|to) (?:capture|catch|get) (?:my |a |the )?(?:first )?(?:pet|animal)s?$/,
    "Use your dart gun until the animal falls asleep. Pick it up, then carry it across the brick edge into your own enclosure."],
  ['capture', /^how long (?:do (?:pets|animals)|does a (?:pet|animal)) (?:sleep|stay asleep)$/,
    "Wild animals usually sleep for forty-five seconds. You've got the first five seconds to pick yours up before other players can."],
  ['carry', /^how (?:do i|can i|to) (?:bring|carry|take) (?:a|my) pet home$/,
    "Head back across the brick edge and walk inside your own fence. Wait for the capture notification before leaving."],
  ['controls', /^how (?:do i|can i|to) open (?:my |the )?bag$/,
    "Press B on your keyboard or tap the bag icon next to your hotbar."],
  ['controls', /^how (?:do i|can i|to) reload(?: my gun)?$/,
    "Press R to reload. Your gun also reloads automatically when it's empty."],
  ['controls', /^how (?:do i|can i|to) (?:equip|use) (?:my |the |a )?(?:gun|dart pistol)$/,
    "Press two or tap the gun slot. Aim at the animal, then click or tap to shoot."],
  ['ranch', /^how (?:do i|can i|to) (?:feed|train|level up) (?:my |a )?(?:pet|animal)s?$/,
    "Open your pet's card and choose Feed. Food gives your pet experience, which unlocks room for more stat upgrades."],
  ['ranch', /^how (?:do i|can i|to) place (?:my |a )?pets?$/,
    "Choose Place on the pet's card, or hold the pet and tap an open spot inside your fence."],
  ['ranch', /^how (?:do i|can i|to) store (?:my |a )?pets?$/,
    "Open the pet's card and choose Unequip. That puts it back in your bag."],
  ['ranch', /^how many pets can i (?:place|store|have)$/,
    "You start with six spots in your ranch and storage for sixty animals. Each rebirth adds a ranch spot, up to twelve."],
  ['riding', /^how (?:do i|can i|to) ride (?:my |a )?pets?$/,
    "Walk up to an awake pet you own and choose Ride. You can also hold it from your bag and tap Ride."],
  ['riding', /^(?:which|what) (?:pets|animals|mounts) can fly$/,
    "The Griffin, Sand Dragon, Dragon, and Violet Wyvern can fly."],
  ['riding', /^how (?:do i|can i|to) fly(?: with my pet)?$/,
    "On a flying mount, hold Jump for about half a second to take off. On mobile, tap Fly."],
  ['chop', /^how (?:do i|can i|to) (?:chop(?: down)? (?:trees|a tree)|(?:earn|get|collect) (?:more )?wood)$/,
    "Equip your bat, face a tree, and keep swinging. You'll get the wood when the tree falls."],
  ['chop', /^how (?:do i|can i|to) (?:turn on |use )?auto ?chop$/,
    "Equip a melee weapon and tap Auto Chop above Rebirth. Face a nearby tree and look for the green arrow."],
  ['rebirth', /^(?:how (?:do i|can i|to) rebirth|what do i need (?:to|for) rebirth|what are the rebirth requirements|what is rebirth|how does rebirth work)$/,
    "Open Rebirth to see which pet you need. Keep that pet and collect the required cash and wood to unlock your next tier."],
];

// Keep a bounded cache of approved answers for this guide build only.
const sections = (guide as Guide).chapters.find(chapter => chapter.slug === 'player-guide')!.sections;
const cache = new Map<string, BotReply>();

export function quickAnswer(text: string, lang: string, site: string): BotReply | undefined {
  if (lang !== 'en') return;
  const phrase = text.toLowerCase().replace(/[’']/g, '').replace(/[.,?!]/g, '').trim()
    .replace(/\s+/g, ' ').replace(/^(?:(?:hey|hello|hi) )?pip /, '').replace(/ please$/, '');
  // Try the whole question first so “what do I do in this game?” still matches.
  const simple = phrase.replace(/^please /, '').replace(/ (?:in|on) (?:this|the) game$/, '');
  const match = answers.find(([, pattern]) => pattern.test(phrase) || pattern.test(simple));
  if (!match) return;
  const [id, , spoken] = match;
  const section = sections.find(s => s.id === id);
  if (!section) return;
  const key = site + spoken;
  const saved = cache.get(key);
  if (saved) return saved;

  const reply: BotReply = {
    spoken, blocks: [{ type: 'text', markdown: spoken }], images: [], suggestions: [],
    sources: [{ title: section.title, url: site + '/guide/player-guide#' + id }],
  };
  // Reuse the guide artwork and figures rather than maintaining a second table.
  const picture = (guide as Guide).images[section.imageIds[0] ?? ''];
  if (picture) {
    reply.images.push({ ...picture, url: site + picture.url });
    reply.blocks.push({ type: 'images', imageIds: [picture.id] });
  }
  if (id === 'rebirth') {
    const table = section.markdown.split('\n').filter(line => line.startsWith('|')).slice(0, 8)
      .map(line => line.split('|').slice(1, 6).map(cell => cell.trim()));
    if (table.length === 8) reply.blocks.push({ type: 'table', columns: table[0]!, rows: table.slice(2) });
  }
  cache.set(key, reply);
  return reply;
}
