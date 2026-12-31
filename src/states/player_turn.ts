import { AnimationManager } from "../bgalibs/bga-animations";
import { MarketComponent, workerIcons } from "../components/market";
import { PanelsComponent } from "../components/panels";
import { Pieces } from "../components/pieces";
import { focusTile, TilePanel } from "../components/tilepanel";
import { TranslationComponent } from "../components/translation";
import { TileInfoCardComponent } from "../components/tileinfocard";
import { VillageComponent } from "../components/village";
import { KFGameDatas, KFPlayer, MarketLot, ResourceType,SkillType, Village, VillageTile, WorkerColor } from "../kfdata";
import { Child, Html } from "../libs/html";
import { MoreAnimations } from "../libs/more-animations";
import { panelRect } from "../libs/panel-rect";
import { UpgradeCost } from "../libs/upgrades";
import { BaseState } from "./base";
import { MOVE_AND_UPGRADE, MoveAndUpgradeArgs } from "./move_upgrade";
import { playingPlayerId } from "../libs/players";

/** What the active player may bid on one market tile (PlayerTurn args, in market order). */
interface BidInfo {
    /** The market tile this is about. */
    tile_id: number;
    /** The color a bid must be, or 'any' (null, as sent now, means the same). */
    color: WorkerColor | 'any' | null;
    /** The smallest total that would be the high bid. */
    min: number;
    /** Whether the player has an outbid bid here that could be moved to another tile. */
    moveable: boolean;
    current_bid: { color: WorkerColor; num: number; workers: Worker[] } | null;
    /** Whether bids on this tile must match the current color (reflects boat4a) */
    must_match: boolean;
}

interface ActivationReward {
    upgrades?: number;
    resource_moves?: number;
    chooseable_resources?: number;
}

/** A tile the active player may use, in the market or any village (PlayerTurn args). */
interface ActivationInfo {
    tile_id: number;
    /** The tile's color so far (its bids or first use), or 'any' (null, as sent now, means the same). */
    color: WorkerColor | 'any' | null;
    /** Whether a use must be in `color` (false with boat 4b). */
    must_match: boolean;
    /** The smallest and largest number of workers for the next use. */
    min: number;
    max: number;
    skill_cost?: SkillType | 'any';
    worker_cost?: WorkerColor | 'any'; // will never be 'multi'
    reward: ActivationReward;
}

interface PlayerTurnArgs {
    // for each tile in the market, the current bidding information
    bidding_info: Record<number,BidInfo>;

    // for each tile in the market or a player's village, information on activating that tile
    activation_info: { [tileId: number]: ActivationInfo };

    // for each tile in your village, the set of neighboring tiles directly connected by roads
    tile_adjacencies: Record<number,number[]>;

    // the tiles in your village that are not yet upgraded mapped to the cost to upgrade
    upgradeable_tiles: Record<number,UpgradeCost>;
}

const BASIC_RESOURCES: ResourceType[] = ['iron', 'stone', 'wood'];
const COLORS: WorkerColor[] = ['red', 'yellow', 'blue', 'green'];
const SKILLS: SkillType[] = ['anvil', 'pickaxe', 'saw'];

type Action = 'bid' | 'use';

/** The workers being chosen for a tile, beside it: once, for a bid or a use. */
interface Pick {
    tileId: number;
    /** What you could do with the tile: a button each. */
    actions: Action[];
    /** Workers from your stock, per color: of one color, unless a use may mix them (boat 4b). */
    stock: Partial<Record<WorkerColor, number>>;
    /** Tiles whose outbid workers move onto this bid or use. */
    moved: number[];
    /** For a use that costs any worker or any skill: what you pay with. */
    payWith: WorkerColor | SkillType | null;
    /** For a use that produces a resource of your choice. */
    resource: ResourceType | null;
    /** Whether the tile's rules show in the panel. */
    rules: boolean;
}

/** Whether the workers chosen are enough for a bid or a use. If not, what it needs: in short on its button, and in a sentence once pressed. */
type Check = { ready: true } | { ready: false, hint: string, why: string };

/**
 * Your turn: bid on a market tile, use a tile (in the market or any village), or pass.
 * Tap a tile and a panel opens beside it (a sheet at the bottom on phones) with your workers: one row per
 * color you could use, where tapping the third worker takes three, and your outbid bids elsewhere as extra
 * buttons in their color's row. You choose them once, then press Bid or Use: a tile you could do both with
 * has both buttons, and each says what it needs. A use also asks what to pay with (when it costs any worker
 * or skill) and which resource to take (Workshop). The status bar stays as it was, with Pass.
 */
export class PlayerTurnState extends BaseState<PlayerTurnArgs> {

    private pick: Pick | null = null;
    /** Escape cancels it, as it closes dialogs. */
    private readonly panel = new TilePanel(() => this.cancelPick());
    private readonly onTile = (mt: MarketLot) => this.startPick(mt.id);
    private readonly onVillageTile = (t: VillageTile) => this.startPick(t.tile_id);

    constructor(bga: Bga<KFPlayer, KFGameDatas>, animationManager: AnimationManager, private market: MarketComponent,
        private villages: VillageComponent, private translations: TranslationComponent, private panels: PanelsComponent, private tileInfoCard: TileInfoCardComponent,
        private animations: MoreAnimations) {
        super(bga, animationManager, { activation_info: {}, bidding_info: {}, tile_adjacencies: {}, upgradeable_tiles: {} });
    }

    override onEnteringState(args: PlayerTurnArgs, isCurrentPlayerActive: boolean): void {
        if (!isCurrentPlayerActive) { return; }
        this.market.addHandler(this.onTile);
        this.villages.addHandler(this.onVillageTile);
        this.showChoices();
    }

    /** Nothing to draw (the status bar moves on by itself); handled so it's said, like the other moves (keyflower.ts). */
    async notif_playerPassed() { }

    /**
     * Workers added to a bid; moved outbid workers come with them. `moved_from` lists the tiles the
     * moved groups leave: they're taken off there here, so everything happens in this one notification.
     */
    async notif_bidMade(args: { player_id: number, marketlot_id: number, full_bid: WorkerColor[], bid_from_stock: WorkerColor[], moved_from: number[] }) {
        // The bid flies to its tile from where a moved group was drawn, or, with workers from
        // stock only, from the player's panel. Read before the moved groups leave their tiles.
        const from = args.moved_from.map(id => this.market.bidRect(id, args.player_id)).find(r => r)
            ?? panelRect(args.player_id, `.kf_worker[data-kf-color="${args.full_bid[0]}"]`);
        args.moved_from.forEach(id => this.market.removeBid(id, args.player_id));
        this.market.addToBid(args.marketlot_id, args.player_id, args.full_bid);
        // Without any visible origin (no panel shown) the bid just appears.
        if (from) {
            await this.market.flyBid(args.marketlot_id, args.player_id, from);
        }
        // Your stock is only sent to you: take out the workers that are now on the tile.
        const village = this.bga.gameui.gamedatas.villages[args.player_id];
        if (village?.workers) {
            this.removeVillageWorkers(village, args.bid_from_stock);
            this.panels.updatePrivateRow();   // your workers' counts
        }
    }

    private removeVillageWorkers(village: Village, workersToRemove: WorkerColor[]) {
        workersToRemove.forEach(w => {
            const i = village.workers!.indexOf(w);
            if (i >= 0) {
                village.workers!.splice(i, 1);
            }
        })
    }

    /**
     * A tile used (in the market or a village): its workers become a new row on the tile, flying from
     * where they were (an outbid bid they leave, or the player's panel). `moved_from` lists the tiles the
     * moved bids leave, as in bidMade. Then what it produced leaves the tile: resources fly to the
     * destination tile (the tile itself, or Home for a market tile), workers and tools to your panel. Only
     * you see those: what another player draws is theirs to know. Its moves and upgrades come next
     * (resourcesMoved, tilesUpgraded).
     */
    async notif_tileActivated(args: {
        tile_id: number, player_id: number, workers: WorkerColor[], from_stock: WorkerColor[], moved_from: number[],
        produced: { workers: WorkerColor[], resources: ResourceType[], skills: SkillType[], upgrades: number, dest_tile_id: number | null },
        worker_pmt: WorkerColor | null, skill_pmt: SkillType | null,
    }) {
        const produced = { workers: args.produced?.workers ?? [], skills: args.produced?.skills ?? [] };

        // Read before the moved bids leave their tiles.
        const from = args.moved_from.map(id => this.market.bidRect(id, args.player_id)).find(r => r)
            ?? panelRect(args.player_id, `.kf_worker[data-kf-color="${args.workers[0]}"]`);

        args.moved_from.forEach(id => this.market.removeBid(id, args.player_id));
        const inMarket = !!this.market.tile(args.tile_id);
        // Your workers are on the tile now: no longer shown as not confirmed, or they're there twice
        if (args.player_id == playingPlayerId(this.bga)) { this.market.setPendingUse(null); this.villages.setPendingUse(null); }
        if (inMarket) { this.market.addUse(args.tile_id, args.workers); } else { this.villages.addUse(args.tile_id, args.workers); }
        if (from) {
            await (inMarket ? this.market.flyUse(args.tile_id, from) : this.villages.flyUse(args.tile_id, from));
        }
        // Your stock is only sent to you: take out the workers that are now on the tile.
        const village = this.bga.gameui.gamedatas.villages[args.player_id];
        if (village?.workers) {
            this.removeVillageWorkers(village, args.from_stock.concat(args.worker_pmt ?? []));
            if (args.skill_pmt) {
                const i = village.skills!.indexOf(args.skill_pmt);
                if (i >= 0) {
                    village.skills!.splice(i, 1);
                }
            }
            this.panels.updatePrivateRow();
        }
        const used = document.getElementById(`kf_tile_${args.tile_id}`)?.getBoundingClientRect();
        const dest = args.produced?.dest_tile_id, resources = args.produced?.resources ?? [];
        if (dest != null && resources.length) {
            await this.villages.addResources(dest, resources, dest == args.tile_id ? undefined : used);
        }
        if (village?.workers && (produced.workers.length || produced.skills.length)) {
            await this.animations.flyPieces([
                ...produced.workers.map(w => ({ el: Pieces.workerEl(w), from: used, to: panelRect(args.player_id, `.kf_worker[data-kf-color="${w}"]`) })),
                ...produced.skills.map(s => ({ el: Pieces.toolEl(s), from: used, to: panelRect(args.player_id, `.kf_icon_skill[data-kf-kind="${s}"]`) })),
            ], Pieces.FLYING);
            village.workers = [...village.workers, ...produced.workers];
            village.skills = [...(village.skills ?? []), ...produced.skills];
            this.panels.updatePrivateRow();
        }
    }

    /** An outbid bid moved to another tile. For the log only: bidMade or tileActivated, which follows, moves it. */
    async notif_bidMoved(args: { player_id: number, tile_id: number }) {
    }

    override onLeavingState(args: PlayerTurnArgs, isCurrentPlayerActive: boolean): void {
        this.market.removeHandler(this.onTile);
        this.villages.removeHandler(this.onVillageTile);
        this.market.setSelectable([]);
        this.market.setSelected(null);
        this.villages.setSelectable([]);
        this.villages.setSelected(null);
        this.panel.close();
        this.pick = null;
    }

    /** The turn's first step: tiles you can bid on or use are highlighted, and Pass. */
    private showChoices(): void {
        this.pick = null;
        this.panel.close();
        this.market.setSelected(null);
        this.villages.setSelected(null);
        const marketIds = this.bga.gameui.gamedatas.market.map(mt => mt.id);
        this.market.setSelectable(marketIds.filter(id => this.colorsFor(id).length > 0 || this.usable(id)));
        this.villages.setSelectable(Object.keys(this.args.activation_info ?? []).map(Number).filter(id => this.usable(id)));
        const gs = this.bga.gameui.gamedatas.gamestate as any;
        this.bga.statusBar.setTitle(gs.descriptionmyturn ?? '', gs.args);
        this.bga.statusBar.removeActionButtons();
        this.bga.statusBar.addActionButton(_('Pass'), () => this.pass(), { color: 'secondary' });
    }

    // --- what you have ---

    /** Your village's data (with your stock and tools, sent only to you), when you play. */
    private myVillage(): Village | undefined {
        const me = playingPlayerId(this.bga);
        return me == null ? undefined : this.bga.gameui.gamedatas.villages[me];
    }

    private stock(): WorkerColor[] {
        return this.myVillage()?.workers ?? [];
    }

    private stockOf(color: WorkerColor): number {
        return this.stock().filter(w => w == color).length;
    }

    private skills(): SkillType[] {
        return this.myVillage()?.skills ?? [];
    }

    /**
     * Your outbid bids, in a color, which could move onto this tile: on other tiles to bid, and also
     * the one on this tile itself to use it (the rules allow it; the designer confirmed, see #63).
     */
    private movable(tileId: number, color: WorkerColor, action: Action): { tileId: number, num: number }[] {
        const me = playingPlayerId(this.bga);
        return this.bga.gameui.gamedatas.market
            .filter(mt => (action == 'use' || mt.id != tileId) && this.args.bidding_info[mt.id]?.moveable)
            .map(mt => ({ tileId: mt.id, workers: mt.bids.find(b => b.player_id == me)?.workers ?? [] }))
            .filter(m => m.workers.length > 0 && m.workers[0] == color)
            .map(m => ({ tileId: m.tileId, num: m.workers.length }));
    }

    /** The color your workers must have to bid on this tile, or to use it: null if you can choose, or mix them. */
    private fixedColor(tileId: number, action: Action): WorkerColor | null {
        const bid = this.args.bidding_info[tileId], use = this.args.activation_info[tileId];
        const color = action == 'bid' ? bid?.current_bid?.color ?? bid?.color : use?.must_match ? use.color : null;
        return color && color != 'any' ? color : null;
    }

    /** How many more workers this tile needs from you to be the high bid. */
    private needed(tileId: number): number {
        const info = this.args.bidding_info[tileId];
        return info ? info.min - (info.current_bid?.num ?? 0) : 0;
    }

    /** The colors you could bid on this tile with: allowed, and enough of them. */
    private colorsFor(tileId: number): WorkerColor[] {
        const info = this.args.bidding_info[tileId];
        if (!info) { return []; }
        const fixedColor = this.fixedColor(tileId, 'bid');
        const colors: WorkerColor[] = fixedColor ? [fixedColor] : COLORS;
        return colors.filter(c =>
            this.stockOf(c) + this.movable(tileId, c, 'bid').reduce((n, m) => n + m.num, 0) >= this.needed(tileId));
    }

    // --- using a tile ---

    /** The worker color a use's cost asks for (a fixed one, or the one chosen for "any worker"). */
    private costWorker(info: ActivationInfo, p?: Pick | null): WorkerColor | null {
        if (info.worker_cost === 'any') {
            return p?.payWith && (COLORS as string[]).includes(p.payWith) ? p.payWith as WorkerColor : null;
        }
        return info.worker_cost ?? null;
    }

    /** The tool a use's cost asks for (a fixed one, or the one chosen for "any tool"). */
    private costSkill(info: ActivationInfo, p?: Pick | null): SkillType | null {
        if (info.skill_cost === 'any') {
            return p?.payWith && (SKILLS as string[]).includes(p.payWith) ? p.payWith as SkillType : null;
        }
        return info.skill_cost ?? null;
    }

    /** Whether you have what the use costs. */
    private canPay(info: ActivationInfo): boolean {
        if (info.worker_cost == 'any') {
            return this.stock().length > 0;
        }
        if (info.skill_cost == 'any') {
            return this.skills().length > 0;
        }
        const w = this.costWorker(info), k = this.costSkill(info);
        return w ? this.stockOf(w) > 0 : k ? this.skills().some(s => s == k) : true;
    }

    /**
     * Whether a use may mix colors: with boat 4b, on a tile that has a color already, from its bids or its
     * first use. On a tile nobody has bid on or used, the first workers are all one color, as for everyone.
     */
    private mayMixActivatingWorkerColors(info: ActivationInfo): boolean {
        return !info.must_match && !!info.color && info.color != 'any';
    }

    /** Workers of a color you can place on a use: your stock, less one if it pays the cost. */
    private usableStock(info: ActivationInfo, color: WorkerColor, p?: Pick | null): number {
        return this.stockOf(color) - (this.costWorker(info, p) == color ? 1 : 0);
    }

    /** The colors you could use this tile with: allowed, and enough of them. */
    private useColorsFor(tileId: number): WorkerColor[] {
        const info = this.args.activation_info[tileId];
        if (!info || !this.canPay(info)) { return []; }
        const has = (c: WorkerColor) => this.usableStock(info, c) + this.movable(tileId, c, 'use').reduce((n, m) => n + m.num, 0);
        // Mixing (boat 4b): every color you have counts towards the minimum together
        if (this.mayMixActivatingWorkerColors(info)) { return COLORS.filter(c => has(c) > 0); }
        const fixedColor = this.fixedColor(tileId, 'use');
        const colors = fixedColor ? [fixedColor] : COLORS;
        return colors.filter(c => has(c) >= info.min);
    }

    private usable(tileId: number): boolean {
        const info = this.args.activation_info[tileId], colors = this.useColorsFor(tileId);
        if (info && this.mayMixActivatingWorkerColors(info)) {
            return colors.reduce((n, c) => n + this.usableStock(info, c) + this.movable(tileId, c, 'use').reduce((k, m) => k + m.num, 0), 0) >= info.min;
        }
        return colors.length > 0;
    }

    private needsResource(tileId: number): boolean {
        return (this.args.activation_info[tileId]?.reward.chooseable_resources ?? 0) > 0;
    }

    // --- choosing a bid or use ---

    private startPick(tileId: number): void {
        // Already open: the keyboard goes back to it
        if (this.pick?.tileId == tileId) { this.focusPanel(); return; }
        const inMarket = !!this.market.tile(tileId);
        const actions: Action[] = [];
        if (inMarket && this.colorsFor(tileId).length > 0) { actions.push('bid'); }
        if (this.usable(tileId)) { actions.push('use'); }
        if (!actions.length) { return; }
        this.pick = { tileId, actions, stock: {}, moved: [], payWith: null, resource: null, rules: false };
        this.market.setSelected(inMarket ? tileId : null);
        this.villages.setSelected(inMarket ? null : tileId);
        this.panel.open(tileId, 'kf_pick_title', ...this.pickContent());
        // Selecting redraws the tile, which loses keyboard focus: it goes to the first worker instead
        this.focusPanel();
    }

    private focusPanel(): void {
        this.panel.find('.kf_pick_worker[tabindex="0"]')?.focus({ preventScroll: true });
    }

    /** Back from the panel to the tile it was opened from (Cancel removes the button that had focus). */
    private cancelPick(): void {
        const tileId = this.pick?.tileId;
        this.showChoices();
        if (tileId != null) { focusTile(tileId, { preventScroll: true }); }
    }

    /** Your outbid bids in a color that could move here, with either action. */
    private movableHere(p: Pick, color: WorkerColor): { tileId: number, num: number }[] {
        return this.movable(p.tileId, color, p.actions.includes('use') ? 'use' : 'bid');
    }

    /**
     * The workers a pick would place, per color: from your stock, and the outbid groups it moves. Your
     * outbid bid on this very tile counts for a use only: for a bid, it's there already.
     */
    private colorCounts(p: Pick, action: Action): Partial<Record<WorkerColor, number>> {
        const counts: Partial<Record<WorkerColor, number>> = {};
        COLORS.forEach(c => {
            const n = (p.stock[c] ?? 0) + this.movable(p.tileId, c, action).filter(m => p.moved.includes(m.tileId)).reduce((k, m) => k + m.num, 0);
            if (n) { counts[c] = n; }
        });
        return counts;
    }

    private total(p: Pick, action: Action): number {
        return Object.values(this.colorCounts(p, action)).reduce((n, k) => n + k, 0);
    }

    /** What a pick places, under its number on the button: "red", or "1 red, 1 yellow". */
    private countsText(p: Pick, action: Action): string {
        const counts = this.colorCounts(p, action), colors = COLORS.filter(c => counts[c]);
        return colors.length == 1 ? this.translations.color(colors[0]!) : colors.map(c => `${counts[c]} ${this.translations.color(c)}`).join(', ');
    }

    /** Whether the workers may be of several colors: for a use only, with boat 4b. */
    private mayMix(p: Pick): boolean {
        return p.actions.includes('use') && this.mayMixActivatingWorkerColors(this.args.activation_info[p.tileId]!);
    }

    /** Choosing a color puts back the others, unless they may mix. */
    private setColor(p: Pick, color: WorkerColor): void {
        if (this.mayMix(p)) { return; }
        p.stock = p.stock[color] ? { [color]: p.stock[color] } : {};
        p.moved = p.moved.filter(id => this.movableHere(p, color).some(m => m.tileId == id));
    }

    /** The colors for a bid or a use, a row each. */
    private pickColors(p: Pick): WorkerColor[] {
        const colors = new Set(p.actions.flatMap(a => a == 'bid' ? this.colorsFor(p.tileId) : this.useColorsFor(p.tileId)));
        return COLORS.filter(c => colors.has(c));
    }

    /** Your workers of a color to choose from. Only for a use, without the one that pays its cost; a bid could take that one too. */
    private pickStock(p: Pick, color: WorkerColor): number {
        return p.actions.includes('bid') && this.colorsFor(p.tileId).includes(color) ? this.stockOf(color)
            : this.usableStock(this.args.activation_info[p.tileId]!, color, p);
    }

    private showPick(): void {
        // Every tap draws the panel again; keyboard focus returns to the button that had it
        const focused = (document.activeElement as HTMLElement | null)?.dataset['kfKey'];
        this.panel.show(this.pickContent(focused));
        if (focused) { this.panel.find(`[data-kf-key="${focused}"]`)?.focus({ preventScroll: true }); }
    }

    /** The panel: the tile's name with its rules, your workers, what else a use asks for, and the buttons. */
    private pickContent(focused?: string): HTMLElement[] {
        const p = this.pick!, fmt = (s: string, args: Record<string, string>) => this.bga.gameui.format_string(s, args);
        const type = this.market.tile(p.tileId)?.tiletype ?? this.villages.tile(p.tileId)!.tiletype;
        const info = p.actions.includes('use') ? this.args.activation_info[p.tileId]! : null;

        const rulesButton = Html.button({ classes: 'kf_pick_rules', text: _('Rules'), attrs: { 'aria-expanded': p.rules, 'data-kf-key': 'rules' } });
        rulesButton.addEventListener('click', () => { p.rules = !p.rules; this.showPick(); });
        const head = Html.div({ classes: 'kf_pick_head' }, Html.h3({ id: 'kf_pick_title', text: this.translations.tileName(type) }), rulesButton);
        const rules = p.rules ? this.tileInfoCard.details(type, p.tileId) : undefined;

        // Which workers. Pressing Bid or Use too early shows what's missing here instead, in red (a live region, so it's read out)
        const fixed = p.actions.map(a => this.fixedColor(p.tileId, a)), fixedColor = fixed.every(c => c == fixed[0]) ? fixed[0] : null;
        const msg = Html.p({ id: 'kf_pick_msg', classes: 'kf_pick_rule', attrs: { role: 'status' } },
            this.mayMix(p) ? _('Choose your workers. Your boat 4b lets you mix colors to use the tile')
                : fixedColor ? fmt(_('Choose your ${color} workers'), { color: this.translations.color(fixedColor) }) : _('Choose workers of one color'),
            fixedColor && !this.mayMix(p) ? Html.span({ classes: 'kf_worker', attrs: { 'data-kf-color': fixedColor, 'aria-hidden': 'true' } }) : undefined);
        // Only a use is limited to 6 workers on the tile: with Bid there too, its own button says when it's too many
        const fits = (total: number) => {
            if (p.actions.includes('bid') || total <= info!.max) { return true; }
            this.explain(msg, this.roomText(info!.max));
            return false;
        };
        const widest = info ? 'use' : 'bid';

        const rows = this.pickColors(p).map(color => {
            const chosen = p.stock[color] ?? 0;
            /** Workers chosen besides these, if this color's are chosen. */
            const others = () => this.mayMix(p) || this.colorCounts(p, widest)[color] ? this.total(p, widest) : 0;
            return Html.div({ classes: 'kf_pick_row', attrs: { role: 'group', 'aria-label': this.translations.color(color) } },
                ...Array.from({ length: Math.max(0, this.pickStock(p, color)) }, (_x, i) => {
                    const pressed = i < chosen;
                    // The number says what a tap takes: the third worker takes three.
                    const b = Html.button({
                            classes: ['kf_pick_worker', 'kf_pick_one', pressed ? 'kf_on' : ''],
                            attrs: { 'aria-pressed': pressed, 'aria-label': `${i + 1} ${this.translations.color(color)}`, 'data-kf-key': `${color}:${i + 1}` },
                        },
                        workerIcons(color, 1),
                        Html.span({ classes: 'kf_pick_num', text: String(i + 1), attrs: { 'aria-hidden': 'true' } }));
                    // Tapping the nth worker takes n; tapping the last one taken again takes one fewer.
                    b.addEventListener('click', () => {
                        const next = chosen == i + 1 ? i : i + 1;
                        if (!fits(others() - chosen + next)) { return; }
                        this.setColor(p, color);
                        p.stock[color] = next;
                        this.showPick();
                    });
                    return b;
                }),
                ...this.movableHere(p, color).map(m => {
                    const pressed = p.moved.includes(m.tileId);
                    // Your outbid bid on the tile you're using says so, rather than naming it again
                    const from = m.tileId == p.tileId ? null : this.translations.tileName(this.market.tile(m.tileId)!.tiletype);
                    const where = from ? _('Outbid on ${tile}').replace('${tile}', from) : _('Outbid here');
                    const b = Html.button({
                            classes: ['kf_pick_worker', 'kf_pick_group', pressed ? 'kf_on' : ''],
                            attrs: { 'aria-pressed': pressed, 'aria-label': `${where}, ${m.num} ${this.translations.color(color)}`, 'data-kf-key': `from:${m.tileId}` },
                        },
                        workerIcons(color, m.num),
                        Html.span({ text: where }));
                    b.addEventListener('click', () => {
                        if (!pressed && !fits(others() + m.num)) { return; }
                        this.setColor(p, color);
                        p.moved = pressed ? p.moved.filter(id => id != m.tileId) : [...p.moved, m.tileId];
                        this.showPick();
                    });
                    return b;
                }),
            );
        });
        const cost = info ? this.costText(p, info) : undefined;
        // The workers, and each choice row, are one Tab stop each, moved inside with the arrow keys
        const rowsEl = Html.div({ classes: 'kf_pick_rows', attrs: { role: 'group', 'aria-label': _('Your workers'), 'aria-describedby': cost ? `kf_pick_msg ${cost.id}` : 'kf_pick_msg' } }, ...rows);
        const choices = info ? this.choices(p, info) : [];
        [rowsEl, ...choices].forEach(group => this.rove(group, focused));

        // Bid and Use first and Cancel after them, as in other BGA games. In red and at the right: BGA's
        // guidelines reserve red for cancel, undo and exit ("mandatory for UX consistency")
        const actionsEl = Html.div({ classes: 'kf_pick_actions' });
        p.actions.forEach(a => this.actionButton(p, a, msg, actionsEl));
        this.bga.statusBar.addActionButton(_('Cancel'), () => this.cancelPick(), { color: 'alert', classes: 'kf_cancel', destination: actionsEl }).dataset['kfKey'] = 'cancel';

        return [head, ...(rules ? [rules] : []), msg, rowsEl, ...(cost ? [cost] : []), ...choices, actionsEl];
    }

    /**
     * Bid or Use: what it does, over what it does it with, or what it still needs. Grey until it has
     * that, but never disabled: pressed too early, it says what's missing and keeps focus.
     */
    private actionButton(p: Pick, action: Action, msg: HTMLElement, to: HTMLElement): void {
        const check = this.check(p, action), n = this.total(p, action);
        const more = action == 'bid' && this.args.bidding_info[p.tileId]?.current_bid;
        const text = action == 'use' ? (n ? _('Use with ${n}') : _('Use')) : more ? (n ? _('Bid ${n} more') : _('Bid more')) : n ? _('Bid ${n}') : _('Bid');
        const b = this.bga.statusBar.addActionButton(this.bga.gameui.format_string(text, { n: String(n) }),
            () => { if (!check.ready) { this.explain(msg, check.why); } else if (action == 'use') { void this.actActivate(); } else { void this.actBid(); } },
            { destination: to, classes: check.ready ? 'kf_go' : 'kf_go kf_not_yet' });
        b.dataset['kfKey'] = action;
        b.append(' ', Html.span({ classes: 'kf_go_with', text: check.ready ? this.countsText(p, action) : check.hint }));
    }

    /**
     * One Tab stop for a group of buttons (the one last used, else the first chosen, else the first);
     * the arrow keys move inside it: left and right along it, up and down to the same place in the row
     * before or after (one row per color), Home and End to its ends.
     */
    private rove(group: HTMLElement, focusedKey?: string): void {
        const items = Array.from(group.querySelectorAll<HTMLButtonElement>('button'));
        if (!items.length) { return; }
        const start = items.find(b => b.dataset['kfKey'] == focusedKey) ?? items.find(b => b.getAttribute('aria-pressed') == 'true') ?? items[0]!;
        items.forEach(b => { b.tabIndex = b == start ? 0 : -1; });
        const rows = Array.from(group.querySelectorAll<HTMLElement>('.kf_pick_row'));
        group.addEventListener('keydown', e => {
            const at = e.target as HTMLButtonElement, i = items.indexOf(at);
            if (i < 0) { return; }
            let next: HTMLButtonElement | undefined;
            if (e.key == 'ArrowRight') { next = items[i + 1]; }
            else if (e.key == 'ArrowLeft') { next = items[i - 1]; }
            else if (e.key == 'Home') { next = items[0]; }
            else if (e.key == 'End') { next = items[items.length - 1]; }
            else if (e.key == 'ArrowDown' || e.key == 'ArrowUp') {
                const r = rows.findIndex(row => row.contains(at));
                if (r < 0) { next = items[i + (e.key == 'ArrowDown' ? 1 : -1)]; }
                else {
                    const to = rows[r + (e.key == 'ArrowDown' ? 1 : -1)];
                    const col = Array.from(rows[r]!.querySelectorAll('button')).indexOf(at);
                    const there = to ? Array.from(to.querySelectorAll<HTMLButtonElement>('button')) : [];
                    next = there[Math.min(col, there.length - 1)];
                }
            }
            else { return; }
            e.preventDefault();
            if (next) {
                items.forEach(b => { b.tabIndex = -1; });
                next.tabIndex = 0;
                next.focus();
                // On phones a row of workers scrolls sideways, and Chrome leaves a worker that's partly
                // hidden where it is when it gets focus
                next.scrollIntoView({ block: 'nearest', inline: 'nearest' });
            }
        });
    }

    /**
     * What a worker a use costs does to the ones you choose: "1 yellow is kept for the cost" is why a color
     * shows one worker fewer than you have, or isn't there; when you could bid that one too, "Using it costs
     * 1 yellow". Only when you could have used that color here.
     */
    private costText(p: Pick, info: ActivationInfo): HTMLElement | undefined {
        const cost = this.costWorker(info, p), fixedColor = this.fixedColor(p.tileId, 'use');
        if (!cost || (fixedColor && fixedColor != cost && !this.mayMix(p))) { return undefined; }
        const kept = this.pickStock(p, cost) < this.stockOf(cost);
        const [before, after] = (kept ? _('1 ${color} is kept for the cost') : _('Using it costs 1 ${color}')).split('${color}');   // the meeple right after its word
        return Html.p({ id: 'kf_pick_cost', classes: 'kf_pick_rule' },
            before, this.translations.color(cost), Html.span({ classes: 'kf_worker', attrs: { 'data-kf-color': cost, 'aria-hidden': 'true' } }), after);
    }

    private roomText(room: number): string {
        return this.bga.gameui.format_string(_('Room for ${n} more: 6 workers at most on a tile'), { n: String(room) });
    }

    /** A use's extra choices: what to pay with (when it costs any worker or tool), and which resource to take. */
    private choices(p: Pick, info: ActivationInfo): HTMLElement[] {
        const out: HTMLElement[] = [], both = p.actions.length > 1;
        const pay = both ? _('To use it, pay with') : _('Pay with'), take = both ? _('To use it, take') : _('Take');
        const row = (label: string, options: { key: string, value: string, content: Child[], label: string }[], chosen: string | null, set: (v: string) => void) => {
            out.push(Html.div({ classes: 'kf_pick_choice', attrs: { role: 'group', 'aria-label': label } },
                Html.span({ classes: 'kf_pick_label', text: label, attrs: { 'aria-hidden': 'true' } }),
                ...options.map(o => {
                    const b = Html.button({ classes: ['kf_pick_worker', chosen == o.value ? 'kf_on' : ''], attrs: { 'aria-pressed': chosen == o.value, 'aria-label': o.label, 'data-kf-key': o.key } }, ...o.content);
                    b.addEventListener('click', () => { set(o.value); this.showPick(); });
                    return b;
                })));
        };
        if (info.worker_cost == 'any') {
            row(pay, COLORS.filter(c => this.stockOf(c) > 0).map(c => ({ key: `pay:${c}`, value: c, content: [workerIcons(c, 1)], label: this.bga.gameui.format_string(_('Pay with 1 ${color}'), { color: this.translations.color(c) }) })),
                p.payWith, v => { const c = v as WorkerColor; p.payWith = c; p.stock[c] = Math.min(p.stock[c] ?? 0, Math.max(0, this.pickStock(p, c))); });
        }
        if (info.skill_cost == 'any') {
            row(pay, SKILLS.filter(k => this.skills().some(s => s == k)).map(k => ({ key: `pay:${k}`, value: k, content: [Html.span({ classes: 'kf_icon_skill', attrs: { 'data-kf-kind': k } }), this.translations.skill(k)], label: this.bga.gameui.format_string(_('Pay with 1 ${skill}'), { skill: this.translations.skill(k) }) })),
                p.payWith, v => { p.payWith = v as SkillType; });
        }
        if (this.needsResource(p.tileId)) {
            row(take, BASIC_RESOURCES.map(r => ({ key: `res:${r}`, value: r, content: [Html.span({ classes: 'kf_icon_resource', attrs: { 'data-kf-kind': r, 'aria-hidden': 'true' } }), this.translations.resource(r)], label: this.bga.gameui.format_string(_('Take 1 ${resource}'), { resource: this.translations.resource(r) }) })),
                p.resource, v => { p.resource = v as ResourceType; });
        }
        return out;
    }

    /** Whether the workers chosen do for a bid or a use, or what that still needs. */
    private check(p: Pick, action: Action): Check {
        const info = action == 'use' ? this.args.activation_info[p.tileId]! : null, need = info ? info.min : this.needed(p.tileId);
        const fmt = (s: string, args: Record<string, string>) => this.bga.gameui.format_string(s, args);
        const no = (hint: string, why: string): Check => ({ ready: false, hint, why });
        const mixing = !!info && this.mayMix(p), fixed = mixing ? null : this.fixedColor(p.tileId, action), allowed = info ? this.useColorsFor(p.tileId) : this.colorsFor(p.tileId);
        const counts = this.colorCounts(p, action), colors = COLORS.filter(c => counts[c]), total = this.total(p, action), color = colors[0];

        if (fixed && colors.some(c => c != fixed)) {
            const args = { color: this.translations.color(fixed) };
            return no(fmt(_('${color} only'), args), action == 'bid' ? fmt(_('Only ${color} workers can bid on this tile'), args) : fmt(_('Only ${color} workers can use this tile'), args));
        }
        if (!mixing && colors.length > 1) { return no(_('one color only'), action == 'bid' ? _('A bid is of one color') : _('A use is of one color')); }
        if (total < need) {
            const hint = fmt(_('${n} or more'), { n: String(need) });
            if (mixing || (color && allowed.includes(color))) {
                if (total) { return no(hint, mixing ? fmt(_('Choose ${n} more'), { n: String(need - total) }) : fmt(_('Choose ${n} more ${color}'), { n: String(need - total), color: this.translations.color(color!) })); }
            }
            return no(hint, need == 1 ? _('Choose a worker')
                : mixing ? fmt(_('Choose at least ${n} workers'), { n: String(need) })
                : fixed ? fmt(_('Choose at least ${n} ${color}'), { n: String(need), color: this.translations.color(fixed) })
                : fmt(_('Choose at least ${n} workers of one color'), { n: String(need) }));
        }
        if (!info) { return { ready: true }; }
        if (total > info.max) { return no(fmt(_('${n} at most'), { n: String(info.max) }), this.roomText(info.max)); }
        if (info.worker_cost == 'any' && !p.payWith || info.skill_cost == 'any' && !p.payWith) { return no(_('choose a payment'), _('Choose what to pay with')); }
        const cost = this.costWorker(info, p);
        if (cost && (p.stock[cost] ?? 0) > this.usableStock(info, cost, p)) {
            const args = { color: this.translations.color(cost) };
            return no(fmt(_('keep 1 ${color}'), args), fmt(_('Keep 1 ${color}: using the tile costs it'), args));
        }
        if (this.needsResource(p.tileId) && !p.resource) { return no(_('choose a resource'), _('Choose a resource to take')); }
        return { ready: true };
    }

    private explain(msg: HTMLElement, text: string): void {
        // Cleared first, so pressing again reads it out again; the rule line turns red until the next tap.
        msg.textContent = '';
        msg.classList.add('kf_pick_error');
        setTimeout(() => { msg.textContent = text; }, 30);   // not requestAnimationFrame: it waits for the next frame, which a tab in the background never draws
    }

    /**
     * Pass, Bid and Use replace the status bar's buttons, so the keyboard would drop to the top of the
     * page: once the server has taken the action, it goes to the tile you bid on or used (with its new
     * bids in its name), or after a pass to the market's heading. If the server refuses, it stays put.
     */
    private async pass(): Promise<void> {
        await this.bga.actions.performAction('actPass');
        document.getElementById('kf_market_title')?.focus({ preventScroll: true });
    }

    /** A use that lets you move and upgrade goes on to that (a client state), before anything is sent. */
    private startUpgrading(p: Pick): boolean {
        const { tile_adjacencies: adjacencies, upgradeable_tiles: upgradable } = this.args;
        const { reward } = this.args.activation_info[p.tileId]!, village = this.myVillage();
        if (!reward.upgrades || !village) { return false; }
        const counts = this.colorCounts(p, 'use');
        const args: MoveAndUpgradeArgs = {
            player_id: village.player_id,
            use: { tileId: p.tileId, workers: COLORS.flatMap(c => Array<WorkerColor>(counts[c] ?? 0).fill(c)) },
            setup: { tiles: village.tiles.map(t => ({ tile_id: t.tile_id, resources: [...t.resources] })), adjacencies, upgradable, skills: this.skills(), moves: reward.resource_moves ?? 0, upgrades: reward.upgrades },
            activate_args: this.activateArgs(p),
        };
        this.bga.states.setClientState(MOVE_AND_UPGRADE, { args });
        return true;
    }

    private async actBid(): Promise<void> {
        const p = this.pick;
        if (!p) { console.log("no pick?"); return; }
        await this.bga.actions.performAction('actBid', {
                market_tile_id: p.tileId,
                moved_bid_ids: p.moved.filter(id => id != p.tileId),   // for a bid, your workers here are there already
                num_workers_from_stock: this.stockChosen(p).length,
                color: COLORS.find(c => this.colorCounts(p, 'bid')[c]),
            });
        focusTile(p.tileId, { preventScroll: true });
    }

    private async actActivate(): Promise<void> {
        const p = this.pick;
        if (!p) { console.log("no pick?"); return; }
        if (this.startUpgrading(p)) { return; }
        await this.bga.actions.performAction('actActivateProduce', this.activateArgs(p));
        focusTile(p.tileId, { preventScroll: true });
    }

    /** The workers chosen from your stock; the moved groups' come with moved_bid_ids. */
    private stockChosen(p: Pick): WorkerColor[] {
        return COLORS.flatMap(c => Array<WorkerColor>(p.stock[c] ?? 0).fill(c));
    }

    /** A use, as actActivateProduce takes it. */
    private activateArgs(p: Pick): Record<string, unknown> {
        // Workers per color (the server takes several colors for boat 4b), what pays the cost, and the resource taken.
        const info = this.args.activation_info[p.tileId]!;
        return {
            tile_id: p.tileId,
            moved_bid_ids: p.moved,
            worker_pmt: this.costWorker(info, p),
            skill_pmt: this.costSkill(info, p),
            resource_type_reward: p.resource,
            from_stock: JSON.stringify(this.stockChosen(p)),
        };
    }
}
