import { Child, Html } from "../libs/html";
import { chatTop, GAP, isPhoneWidth, PanelPositioner, pointAt } from "../libs/panel-positioner";

/** From a market tile's bids, and from a village tile: room for the point. A lot has some around its tile already. */
const LOT_GAP = 0, TILE_GAP = 12;

/**
 * A small panel beside a tile, for choosing what to do with it: on phones, or without room at either
 * side of the tile, a sheet along the bottom of the screen. Its point shows which tile it's about. The game goes on behind it: other tiles, Pass
 * and the rest of the page work as always. It scrolls with the page, so it stays by its tile.
 */
export class TilePanel {
    private el: HTMLElement | null = null;
    private tileId = 0;
    private readonly onResize = () => this.place();
    /** A village wider than its box scrolls sideways under the panel. */
    private readonly onScroll = (e: Event) => { if (e.target != document) { this.place(); } };

    /** Called for Escape pressed anywhere, except where it closes something else or you're typing. */
    constructor(private onEscape: () => void) {}

    /** Opens it beside a tile, named for screen readers by the element with the id `labelledBy`. */
    public open(tileId: number, labelledBy: string, ...content: Child[]): void {
        this.close();
        this.tileId = tileId;
        // A dialog by role, so its name is read as the focus goes in, but not a modal one
        this.el = Html.div({ classes: 'kf_tile_panel', attrs: { role: 'dialog', 'aria-labelledby': labelledBy } });
        this.el.addEventListener('keydown', e => this.leaveWithTab(e));
        document.body.append(this.el);
        document.addEventListener('keydown', this.onKey);
        window.addEventListener('resize', this.onResize);
        window.addEventListener('scroll', this.onScroll, { capture: true, passive: true });
        this.show(content);
        this.scrollTileAboveSheet();
    }

    /** Draws it again, in the same place unless it no longer fits there. */
    public show(content: Child[]): void {
        if (!this.el) { return; }
        // A row of workers scrolled sideways stays so, and so does the panel
        const top = this.el.scrollTop, rows = Array.from(this.el.querySelectorAll('.kf_pick_row')).map(r => r.scrollLeft);
        this.el.replaceChildren(...content.filter((c): c is Node | string => c !== undefined));
        this.el.querySelectorAll('.kf_pick_row').forEach((r, i) => { r.scrollLeft = rows[i] ?? 0; });
        this.el.scrollTop = top;
        this.place();
    }

    public close(): void {
        this.el?.remove();
        this.el = null;
        document.removeEventListener('keydown', this.onKey);
        window.removeEventListener('resize', this.onResize);
        window.removeEventListener('scroll', this.onScroll, { capture: true });
        document.documentElement.style.removeProperty('--kf-sheet-h');
    }

    public find(selector: string): HTMLElement | null {
        return this.el?.querySelector<HTMLElement>(selector) ?? null;
    }

    private readonly onKey = (e: KeyboardEvent) => {
        const typing = (e.target as Element | null)?.closest('input, textarea, [contenteditable="true"]');
        if (e.key == 'Escape' && !typing && !e.defaultPrevented) { e.preventDefault(); this.onEscape(); }
    };

    /** The panel is at the end of the page: Tab out of it goes on from its tile instead, either way. */
    private leaveWithTab(e: KeyboardEvent): void {
        if (e.key != 'Tab') { return; }
        const stops = Array.from(this.el!.querySelectorAll<HTMLElement>('button')).filter(b => b.tabIndex >= 0);
        if (document.activeElement != (e.shiftKey ? stops[0] : stops.at(-1))) { return; }
        if (e.shiftKey) { e.preventDefault(); }
        focusTile(this.tileId, { preventScroll: true });
    }

    private tile(): Element | null {
        return document.querySelector(`#kf_lot_${this.tileId}, #kf_tile_${this.tileId}`);
    }

    private place(): void {
        const el = this.el, tile = this.tile();
        if (!el || !tile) { return; }
        const before = el.classList.contains('kf_sheet') ? null : el.getBoundingClientRect(), placed = el.style.top != '';
        el.classList.remove('kf_sheet');
        const free = PanelPositioner.forWindow(), main = document.getElementById('kf_main')!.getBoundingClientRect(), at = tile.getBoundingClientRect(), size = el.getBoundingClientRect();
        const gap = tile.classList.contains('kf_lot') ? LOT_GAP : TILE_GAP;
        // Over the game, rather than over BGA's column at the right, when there's room
        const spot = isPhoneWidth() ? null : free.between(main).beside(at, size, gap) ?? free.beside(at, size, gap);
        if (!spot) {
            el.classList.add('kf_sheet');
            el.style.left = el.style.top = '';
            // Room for BGA's chat buttons, which sit over the sheet's bottom, however tall they are
            el.style.setProperty('--kf-chat-h', `${window.innerHeight - chatTop() + GAP}px`);
            document.documentElement.style.setProperty('--kf-sheet-h', `${window.innerHeight - el.getBoundingClientRect().top}px`);
            return;
        }
        document.documentElement.style.removeProperty('--kf-sheet-h');
        // Drawn again, it stays where it was; if it grew past the window's bottom, it moves up
        const top = placed && before && free.shows(before) ? Math.min(before.top, free.topWithin(before.top, size.height)) : spot.top;
        // From where it is with no offset: whatever BGA puts around the page counts by itself
        el.style.left = el.style.top = '0px';
        const zero = el.getBoundingClientRect();
        el.style.left = `${spot.left - zero.left}px`;
        el.style.top = `${top - zero.top}px`;
        el.dataset['kfSide'] = spot.side;
        el.style.setProperty('--kf-point', `${pointAt(at, top, size.height)}px`);
    }

    /** The tile you chose, with the bids around it, scrolls up out from under the sheet. */
    private scrollTileAboveSheet(): void {
        const at = this.tile()?.getBoundingClientRect();
        if (!at || !this.el?.classList.contains('kf_sheet')) { return; }
        const hidden = at.bottom + GAP - this.el.getBoundingClientRect().top;
        if (hidden > 0) { window.scrollBy(0, hidden); }
    }
}

/** Puts the keyboard on a tile, in the market or a village. */
export function focusTile(tileId: number, options?: FocusOptions): void {
    document.querySelector<HTMLElement>(`#kf_lot_${tileId} .kf_lot_tile, #kf_tile_${tileId}`)?.focus(options);
}
