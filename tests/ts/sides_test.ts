import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { EdgeType } from '../../src/kfdata';
import { freeSides, joinsAt, laidJoins, LaidTile, sideAt } from '../../src/libs/sides';

const R: EdgeType = 'road', W: EdgeType = 'water', O: EdgeType = 'open';
// As the server has them (TileType.php): Home 1, and the Woodcutter with roads on four sides
const EDGES: Record<string, EdgeType[]> = { home1: [R, R, R, W, R, R], woodcutter: [R, O, O, R, R, R] };
const HOME: LaidTile = { tiletype: 'home1', orientation: 1 };

describe('sides', () => {
    it('reads a turned tile\'s sides as the server matches them', () => {
        assert.equal(sideAt(EDGES.home1, 1, 4), W, 'as printed: the river at the bottom');
        assert.equal(sideAt(EDGES.home1, 2, 5), W, 'turned one step clockwise: the river moves to the lower left');
        assert.equal(sideAt(EDGES.home1, 6, 3), W);
    });

    it('gives the side a neighbour turns to a spot', () => {
        const at = new Map([[5050, HOME]]);
        assert.deepEqual(joinsAt(5250, at, EDGES as any), [{ dir: 1, edge: W, tiletype: 'home1' }], 'under Home: its river');
        assert.deepEqual(joinsAt(4850, at, EDGES as any), [{ dir: 4, edge: R, tiletype: 'home1' }], 'above Home: its road');
        assert.deepEqual(joinsAt(5050, at, EDGES as any), []);
    });

    it('gives both sides of a join, which can differ with boat 2a', () => {
        const cutter: LaidTile = { tiletype: 'woodcutter', orientation: 1 };
        const above = new Map([[5050, HOME], [4850, cutter]]), under = new Map([[5050, HOME], [5250, cutter]]);
        assert.deepEqual(laidJoins(4850, cutter, above, EDGES as any), [{ dir: 4, own: R, edge: R, tiletype: 'home1' }]);
        assert.deepEqual(laidJoins(5250, cutter, under, EDGES as any), [{ dir: 1, own: R, edge: W, tiletype: 'home1' }], 'its road, Home\'s river');
        assert.deepEqual(laidJoins(5050, HOME, under, EDGES as any), [{ dir: 4, own: W, edge: R, tiletype: 'woodcutter' }], 'the same join from Home');
    });

    it('lists a tile\'s roads and rivers that meet nothing yet', () => {
        const cutter: LaidTile = { tiletype: 'woodcutter', orientation: 1 };
        const at = new Map([[5050, HOME], [4850, cutter]]);
        assert.deepEqual(freeSides(5050, HOME, at, EDGES as any), { road: [2, 3, 5, 6], water: [4] });
        assert.deepEqual(freeSides(4850, cutter, at, EDGES as any), { road: [1, 5, 6], water: [] });
    });
});
