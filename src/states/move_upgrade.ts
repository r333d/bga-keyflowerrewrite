import { AnimationManager } from "../bgalibs/bga-animations";
import { PendingUse } from "../components/activations";
import { askToConfirm } from "../components/dialogs";
import { MarketComponent } from "../components/market";
import { PanelsComponent } from "../components/panels";
import { focusTile, TilePanel } from "../components/tilepanel";
import { TileInfoCardComponent } from "../components/tileinfocard";
import { TranslationComponent } from "../components/translation";
import { UpgradeChange, UpgradeView, VillageComponent } from "../components/village";
import { KFGameDatas, KFPlayer, ResourceType, VillageTile } from "../kfdata";
import { Html } from "../libs/html";
import { andList } from "../libs/placement";
import { resourceCounts } from "../libs/resources";
import { ResourceMove, upgradedType, UpgradePayment, UpgradePlan, UpgradeRequest, UpgradeSetup } from "../libs/upgrades";
import { focusInView } from "../libs/utils";
import { BaseState } from "./base";

/** BGA wants "client" in the name of a client state. */
export const MOVE_AND_UPGRADE = 'ClientMoveAndUpgrade';

/** A use that lets you move and upgrade (Home, Stable, Farrier, Wainwright), its workers chosen but not sent. */
export interface MoveAndUpgradeArgs {
    player_id: number;
    /** The tile you're using, and the workers chosen for it. */
    use: PendingUse;
    setup: UpgradeSetup;
    /** What actActivate takes for the use, to send with its moves and upgrades. */
    activate_args: Record<string, unknown>;
}

/**
 * Moving resources and upgrading, the second part of your turn when the tile you use allows it (#78), as
 * in the mockup's "Move, upgrade" step. A client state: the server is still in PlayerTurn, and nothing is
 * sent until you confirm. Tap a resource and then a tile to move it, or an outlined tile to upgrade it, in
 * any order. Going back the way it came gives a resource its moves back. A tile to upgrade opens a panel
 * beside it, as for a bid, with a button for each way to pay: so a tap that misses a resource on it doesn't
 * upgrade it, and nothing for upgrading covers the tiles.
 */
export class MoveAndUpgradeState extends BaseState<MoveAndUpgradeArgs> {

    private plan!: UpgradePlan;
    private selected: { tileId: number, resource: ResourceType } | null = null;
    /** The tile chosen to upgrade, its panel open, and whether that shows what the upgraded side does. */
    private choosing: { tileId: number, upgradedSide: boolean } | null = null;
    private readonly panel = new TilePanel(() => this.stepBack());
    private last: number | null = null;
    /** Confirmed and on its way to the server: the plan stays as it is, unless the server refuses it. */
    private sent = false;
    private readonly onTile = (t: VillageTile) => this.tapTile(t.tile_id);
    private readonly onKey = (e: KeyboardEvent) => {
        const typing = (e.target as Element | null)?.closest('input, textarea, [contenteditable="true"]');
        if (e.key == 'Escape' && !typing && !e.defaultPrevented && this.selected) { e.preventDefault(); this.stepBack(); }
    };

    constructor(bga: Bga<KFPlayer, KFGameDatas>, animationManager: AnimationManager, private market: MarketComponent, private villages: VillageComponent,
        private translations: TranslationComponent, private panels: PanelsComponent, private tileInfoCard: TileInfoCardComponent, private say: (text: string) => void) {
        super(bga, animationManager, { player_id: 0, use: { tileId: 0, workers: [] }, setup: { tiles: [], adjacencies: {}, upgradable: {}, skills: [], moves: 0, upgrades: 0 }, activate_args: {} });
    }

    override onEnteringState(args: MoveAndUpgradeArgs, isCurrentPlayerActive: boolean): void {
        this.plan = new UpgradePlan(args.setup);
        this.selected = null;
        this.choosing = null;
        this.last = null;
        this.sent = false;
        this.showUse(args.use);
        this.villages.addHandler(this.onTile);
        document.addEventListener('keydown', this.onKey);
        this.render();
        const village = document.getElementById(`kf_village_${args.player_id}`);
        village?.scrollIntoView({ block: 'nearest' });
        // The picker's button is gone: the keyboard goes to the first thing to do here, not to the top of the page
        focusInView(village?.querySelector<HTMLElement>('button.kf_res_pill') ?? village?.querySelector<HTMLElement>('.kf_tile.kf_selectable')
            ?? document.querySelector<HTMLElement>('#generalactions .bgabutton'));
    }

    /** The turn is over, or restarted: nothing planned is shown any more. */
    override onLeavingState(args: MoveAndUpgradeArgs, isCurrentPlayerActive: boolean): void {
        this.villages.removeHandler(this.onTile);
        document.removeEventListener('keydown', this.onKey);
        this.panel.close();
        void this.villages.setUpgrade(null);
        this.showUse(null);
    }

    // --- once confirmed: everyone gets these, in this state or not (in another window of yours too) ---

    /** The resources moved with a use like Farrier's, one tile at a time (#78). It follows tileActivated. */
    async notif_resourcesMoved(args: { player_id: number, moves: ResourceMove[] }) {
        await this.villages.showMoves(args.player_id, args.moves);
    }

    /** The tiles upgraded with it, and what was paid: resources on the tile, and a tool (yours leaves your stock). */
    async notif_tilesUpgraded(args: { player_id: number, upgrades: UpgradeRequest[] }) {
        await this.villages.showUpgrades(args.player_id, args.upgrades);
        const village = this.bga.gameui.gamedatas.villages[args.player_id];
        if (village?.skills) {
            const left = [...village.skills];
            args.upgrades.forEach(u => { const i = left.findIndex(s => s == u.payment.skill); if (i >= 0) { left.splice(i, 1); } });
            village.skills = left;
            this.panels.updatePrivateRow();
        }
    }

    /** The tile you use shows its workers instead of the outline of a choice: it may not be one to upgrade. */
    private showUse(use: PendingUse | null): void {
        this.market.setPendingUse(use);
        this.villages.setPendingUse(use);
    }

    /** Back to choosing what to do this turn, with the keyboard on the tile you were using. */
    private restart(): void {
        this.bga.states.restoreServerGameState();
        this.focusUsedTile();
    }

    private focusUsedTile(options?: FocusOptions): void {
        focusTile(this.args.use.tileId, options);
    }

    private render(change: UpgradeChange = {}): void {
        const view: UpgradeView = { player_id: this.args.player_id, plan: this.plan, upgrading_tile_id: this.choosing?.tileId ?? null, previously_changed_tile_id: this.last,
            selected_resource: this.selected && { tile_id: this.selected.tileId, resource: this.selected.resource },
            onResource: (tileId, resource) => this.tapResource(tileId, resource), onConfirm: () => { void this.confirm(); } };
        void this.villages.setUpgrade(view, change);
        this.bga.statusBar.removeActionButtons();
        const text = this.statusText();
        this.bga.statusBar.setTitle(text);
        this.say(text);
        this.bga.statusBar.addActionButton(_('Confirm'), () => this.confirm());
        this.bga.statusBar.addActionButton(_('Restart turn'), () => this.restart(), { color: 'alert', classes: 'kf_cancel' });
    }

    // --- what you tap ---

    private tapResource(tileId: number, resource: ResourceType): void {
        if (this.sent) { return; }
        const same = this.selected?.tileId == tileId && this.selected.resource == resource;
        this.selected = same ? null : { tileId, resource };
        this.closePanel();
        this.render();
    }

    private tapTile(tileId: number): void {
        if (this.sent) { return; }
        if (this.selected) {
            const { tileId: from, resource } = this.selected;
            if (!this.plan.destinations(from, resource).has(tileId)) { return; }
            this.plan.move(from, resource, tileId);
            this.selected = null;
            this.last = tileId;
            this.render({ resource_moved: { resource, from_tile_id: from, to_tile_id: tileId } });
            // The keyboard goes with the resource, to move it on or back; Confirm comes just after
            (document.getElementById(`kf_res_${tileId}_${resource}`) ?? document.getElementById(`kf_tile_${tileId}`))?.focus({ preventScroll: true });
        } else if (this.choosing?.tileId == tileId) {
            this.stepBack();
        } else if (this.plan.canUpgrade(tileId)) {
            this.choosing = { tileId, upgradedSide: false };
            this.render();
            this.panel.open(tileId, 'kf_pick_title', ...this.panelContent());
            this.panel.find('.kf_go')?.focus({ preventScroll: true });
        }
    }

    private upgrade(payment: UpgradePayment): void {
        const { tileId } = this.choosing!;
        this.plan.upgrade(tileId, payment);
        this.closePanel();
        this.last = tileId;
        this.render({ tile_upgraded: tileId });
        document.getElementById(`kf_tile_${tileId}`)?.focus({ preventScroll: true });
    }

    /** Escape or Cancel: out of the choice being made, with the keyboard back where it started. */
    private stepBack(): void {
        const at = this.selected ? `kf_res_${this.selected.tileId}_${this.selected.resource}` : `kf_tile_${this.choosing?.tileId}`;
        this.selected = null;
        this.closePanel();
        this.render();
        focusInView(document.getElementById(at));
    }

    private closePanel(): void {
        this.choosing = null;
        this.panel.close();
    }

    /** The panel: the tile's name, with what its upgraded side does, and Upgrade with what it costs, or a button for each way to pay. */
    private panelContent(): HTMLElement[] {
        const c = this.choosing!, type = this.villages.tile(c.tileId)!.tiletype;
        const side = Html.button({ classes: 'kf_pick_rules', text: _('Upgraded side'), attrs: { 'aria-expanded': c.upgradedSide } });
        side.addEventListener('click', () => {
            c.upgradedSide = !c.upgradedSide;
            this.panel.show(this.panelContent());
            this.panel.find('.kf_pick_rules')?.focus({ preventScroll: true });
        });
        const head = Html.div({ classes: 'kf_pick_head' }, Html.h3({ id: 'kf_pick_title', text: this.translations.tileName(type) }), side);
        const rules = c.upgradedSide ? [this.tileInfoCard.list(upgradedType(type))] : [];

        const ways = this.plan.toolOptions(c.tileId).flatMap(skill => this.plan.resourceOptions(c.tileId).map(resources => ({ resources, skill })));
        const actions = Html.div({ classes: 'kf_pick_actions' }), msg = Html.p({ id: 'kf_pick_msg', classes: 'kf_pick_rule' });
        const out = [head, ...rules, msg];
        if (ways.length == 1) {
            msg.append(_('Upgrading it costs'), ' ', ...this.costParts(ways[0]!));
            this.bga.statusBar.addActionButton(_('Upgrade'), () => this.upgrade(ways[0]!), { destination: actions, classes: 'kf_go' }).setAttribute('aria-describedby', msg.id);
        } else {
            msg.append(_('Upgrade it, paying with'));
            out.push(Html.div({ classes: 'kf_pick_ways', attrs: { role: 'group', 'aria-labelledby': msg.id } }, ...ways.map(w => {
                // Light, as the resources on the tile are: iron would hardly show on blue
                const b = Html.button({ classes: ['kf_go', 'kf_pick_way'], attrs: { 'aria-label': this.costOf(w).join(', ') } }, ...this.costParts(w));
                b.addEventListener('click', () => this.upgrade(w));
                return b;
            })));
        }
        this.bga.statusBar.addActionButton(_('Cancel'), () => this.stepBack(), { color: 'alert', classes: 'kf_cancel', destination: actions });
        return [...out, actions];
    }

    private async confirm(): Promise<void> {
        if (this.sent) { return; }
        const left = this.leftText(this.plan.canStillMove() ? this.plan.movesLeft : 0, this.plan.upgradableNow().length ? this.plan.upgradesLeft : 0);
        if (left && !await askToConfirm(this.bga.gameui.format_string(_('${left} left'), { left }), _('Confirm anyway?'))) { return; }
        this.sent = true;
        if (this.choosing) { this.closePanel(); this.render(); }
        try {
            await this.bga.actions.performAction('actActivateUpgrade', { ...this.args.activate_args, resource_moves: JSON.stringify(this.plan.steps()), tile_upgrades: JSON.stringify(this.plan.upgrades) });
            this.focusUsedTile({ preventScroll: true });
        } catch (e) {
            this.sent = false;
            throw e;
        }
    }

    // --- what the status bar says ---

    private tileName(tileId: number): string {
        return this.translations.tileName(this.villages.tile(tileId)!.tiletype);
    }

    /** "1 wood", "1 stone" */
    private counts(resources: ResourceType[]): string[] {
        return resourceCounts(resources).map(([r, n]) => `${n} ${this.translations.resource(r)}`);
    }

    /** "1 wood", "1 stone", "1 saw" */
    private costOf(payment: UpgradePayment): string[] {
        return [...this.counts(payment.resources), ...(payment.skill ? [`1 ${this.translations.skill(payment.skill)}`] : [])];
    }

    /** The same, each with its icon, as on the tile. */
    private costParts(payment: UpgradePayment): HTMLElement[] {
        const icons: [string, string][] = [...resourceCounts(payment.resources).map(([r]): [string, string] => ['kf_icon_resource', r]), ...(payment.skill ? [['kf_icon_skill', payment.skill] as [string, string]] : [])];
        return this.costOf(payment).map((text, i) => Html.span({ classes: 'kf_cost_part' },
            Html.span({ classes: ['kf_icon', icons[i]![0]], attrs: { 'data-kf-kind': icons[i]![1], 'aria-hidden': 'true' } }), text));
    }

    /** "2 moves and 1 upgrade", or empty when there's neither. */
    private leftText(moves: number, upgrades: number): string {
        return andList([moves == 1 ? _('1 move') : moves ? this.bga.gameui.format_string(_('${n} moves'), { n: String(moves) }) : '',
            upgrades == 1 ? _('1 upgrade') : upgrades ? this.bga.gameui.format_string(_('${n} upgrades'), { n: String(upgrades) }) : ''].filter(x => x));
    }

    private statusText(): string {
        const plan = this.plan, moves = plan.movesLeft, use = this.args.use.tileId;
        const name = this.translations.tileName((this.market.tile(use) ?? this.villages.tile(use))!.tiletype);
        if (this.selected) {
            const { tileId, resource } = this.selected, so = plan.arrival(tileId, resource), what = this.translations.resource(resource);
            return so
                ? this.bga.gameui.format_string(_('Moving ${resource} from ${tile}: choose a tile. Numbers are moves from there; ${n} left'), { resource: what, tile: this.tileName(so.path[0]!), n: String(moves + so.path.length - 1) })
                : this.bga.gameui.format_string(_('Moving ${resource}: choose a tile. Numbers are moves; ${n} left'), { resource: what, n: String(moves) });
        }
        const left = this.leftText(plan.canStillMove() ? moves : 0, plan.upgradableNow().length ? plan.upgradesLeft : 0);
        if (plan.upgrades.length) {
            // Costs in brackets: "Wainwright (1 stone, 1 iron) and Quarryman (1 pickaxe)"
            const paid = plan.upgrades.map(u => this.bga.gameui.format_string(_('${tile} (${cost})'), { tile: this.tileName(u.tile_id),
                cost: this.costOf(u.payment).join(', ') }));
            return [this.bga.gameui.format_string(_('Not confirmed: upgrade ${tiles}'), { tiles: andList(paid) }), left ? this.bga.gameui.format_string(_('${left} left'), { left }) : ''].filter(x => x).join('. ');
        }
        // Short: BGA keeps the status bar in view only while it's under a fifth of the window's height (phones)
        if (moves > 0) {
            return this.bga.gameui.format_string(plan.upgradesLeft > 1 ? _('${tile}: move resources (${left} left) and upgrade up to ${n} tiles') : _('${tile}: move resources (${left} left) and upgrade a tile'),
                { tile: name, left: this.leftText(moves, 0), n: String(plan.upgradesLeft) });
        }
        return this.bga.gameui.format_string(plan.upgradableNow().length ? _('${tile}: choose an outlined tile to upgrade, or confirm') : _('${tile}: confirm your moves'), { tile: name });
    }
}
