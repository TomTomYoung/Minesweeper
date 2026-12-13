// Shared by the keyboard and touch views. GameSession owns all rules and scoring.
class Expedition {
    static modes = ['CLASSIC', 'RPG_SIMPLE', 'RPG_LAYERED'];
    static sizes = ['easy', 'medium', 'hard'];

    static create(mode, difficulty, level = 1, total = 0) {
        if (!this.modes.includes(mode) || !this.sizes.includes(difficulty)) throw new RangeError('Invalid preset');
        const settings = new GameConfig();
        const base = GameConfig.applyMode(settings.getConfig(difficulty), mode);
        if (mode === 'RPG_LAYERED') base.treasures = Math.max(4, base.treasures);
        settings.updateConfig(base);
        const run = new GameSession(settings.adjustForLevel(level), level, 0, total, mode);
        run.start();
        return run;
    }

    // Only plain data crosses the storage boundary. Class instances, counters, masks,
    // adjacency numbers and per-floor settings are rebuilt from known constructors.
    static snapshot(run) {
        if (run.isTransitioning || run.isGameOver) return null;
        const board = run.isFirstClick ? null : run.boardData.map(row => row.map(cell => {
            const base = cell.base;
            const kind = base ? base.type : cell.viewType;
            const state = cell.isFlagged ? -1 : !cell.isRevealed ? 0 :
                base ? (base.collected ? 2 : 1) : cell.state;
            return [kind, state, base?.content ?? cell.treasureContent ?? null,
                cell.cover?.type ?? null, cell.cover?.clusterId ?? cell.wallClusterId ?? null];
        }));
        return { v: 1, mode: run.mode, level: run.level, timer: run.timer, ms: run.elapsedMS,
            score: run.score, total: run.totalScore, board };
    }

    static restore(data, mode, difficulty) {
        const valid = ok => { if (!ok) throw new RangeError('Invalid checkpoint'); };
        valid(data?.v === 1 && data.mode === mode && data.level > 0 &&
            [data.level,data.timer,data.score,data.total].every(n=>Number.isSafeInteger(n) && n>=0));
        valid(data.total >= data.score && Number.isFinite(data.ms) && data.ms >= 0 && data.ms < 1000);
        valid(mode !== 'CLASSIC' || data.level === 1);
        const run = this.create(mode, difficulty, data.level, data.total);
        if (data.board === null) {
            valid(!data.score && !data.timer && !data.ms);
            return run;
        }
        const {rows,cols,mines,treasures,stairs,enemies,totalWalls} = run.config;
        const layered = mode === 'RPG_LAYERED';
        const counts = { mines: 0, treasures: 0, stairs: 0, enemies: 0, walls: 0, keys: 0 };
        let hasPickaxe = false;
        valid(Array.isArray(data.board) && data.board.length === rows);
        const board = data.board.map(row => {
            valid(Array.isArray(row) && row.length === cols);
            return row.map(record => {
                valid(Array.isArray(record) && record.length===5);
                const [kind,state,item,cover,cluster] = record;
                valid([-1,0,1,2].includes(state));
                if (kind === 'treasure') {
                    valid(['gold','key','sword','pickaxe'].includes(item));
                    if (item === 'key') counts.keys++;
                    if (state === 2) {
                        if (item === 'key') run.hasKey = true;
                        if (item === 'sword') run.hasSword = true;
                        if (item === 'pickaxe') hasPickaxe = true;
                    }
                } else valid(item === null);
                let cell;
                if (layered) {
                    valid(['mine','treasure','stairs','empty','number'].includes(kind));
                    valid([null,'wall','enemy'].includes(cover));
                    valid(state !== 2 || (kind === 'treasure' && !cover));
                    const base = { type: kind };
                    if (item) Object.assign(base, { content:item, collected:state===2,
                        amount:item==='sword' ? enemies : item==='pickaxe' ? totalWalls : 1 });
                    cell = new LayeredCell(base, cover==='enemy' ? new LayeredEnemyCover() :
                        cover==='wall' ? new LayeredWallCover(cluster) : null);
                } else {
                    valid(cover === null && item !== 'pickaxe');
                    valid(state !== 2 || kind === 'enemy' || kind === 'treasure');
                    switch (kind) {
                        case 'normal': cell = new EmptyLogicCell(); break;
                        case 'mine': cell = new MineLogicCell(); break;
                        case 'treasure': cell = new TreasureLogicCell(item); break;
                        case 'stairs': cell = new StairsLogicCell(); break;
                        case 'enemy': cell = new EnemyLogicCell(); break;
                        case 'wall': cell = new WallLogicCell(); cell.wallClusterId = cluster; break;
                        default: throw new RangeError('Unknown cell');
                    }
                    cell.state = Math.max(0,state);
                    if (cell.isEnemy && state===2) run.enemiesDefeated++;
                }
                cell.isFlagged = state === -1;
                cell.isRevealed = state > 0;
                valid(!(cell.isRevealed && cell.isMine && !cell.cover));
                if (cell.isFlagged) run.flagsLeft--;
                if (cell.isMine) counts.mines++;
                if (cell.isTreasure) counts.treasures++;
                if (cell.isStairs) counts.stairs++;
                if (cell.isEnemy) counts.enemies++;
                if (cell.isWall) counts.walls++;
                return cell;
            });
        });
        valid(run.flagsLeft>=0 && counts.mines===mines && counts.stairs===stairs &&
            counts.treasures===treasures && counts.keys===Number(treasures>0));
        if (layered) {
            valid(counts.walls<=totalWalls && counts.enemies<=enemies);
            valid((hasPickaxe || counts.walls===totalWalls) && (run.hasSword || counts.enemies===enemies));
            run.enemiesDefeated = enemies - counts.enemies;
            run.inventory.swords = run.hasSword ? counts.enemies : 0;
            run.inventory.pickaxes = hasPickaxe ? counts.walls : 0;
            run.hasSword = run.inventory.swords > 0;
            board.forEach((row,r) => row.forEach((cell,c) => {
                const count = BoardGenerator.countNeighborMines(board,rows,cols,r,c);
                cell.base.neighborMines = count;
                if (!cell.isMine && !cell.isTreasure && !cell.isStairs) cell.base.type = count ? 'number' : 'empty';
            }));
        } else {
            valid(counts.walls===totalWalls && counts.enemies===enemies);
            BoardGenerator.calculateNeighborMines(board,rows,cols);
        }
        run.placementCounts = Object.freeze({mines, treasures, stairs, enemies, walls: totalWalls});
        Object.defineProperty(board,'placementCounts',{value:run.placementCounts});
        run.boardData = board;
        run.boardModel = new run.modeDefinition.boardModel(board);
        run.scoreManager = new ScoreManager(data.score,data.total);
        run.isFirstClick = false;
        run.timer = data.timer;
        run.elapsedMS = data.ms;
        return run;
    }

    // Deliberately accepts only information visible to a classic-mode player.
    static clue(visible) {
        let candidate;
        const clues = [];
        for (let r=0; r<visible.length; r++) for (let c=0; c<visible[r].length; c++) {
            const value = visible[r][c];
            if (!Number.isInteger(value)) continue;
            const hidden = [];
            let flags = 0;
            for (let y=r-1; y<=r+1; y++) for (let x=c-1; x<=c+1; x++) {
                if (visible[y]?.[x] === 'flag') flags++;
                if (visible[y]?.[x] === '?') hidden.push([y,x]);
            }
            const evidence = { source:[r,c], hidden, flags, value };
            if (flags>value || flags+hidden.length<value) return {...evidence, kind:'conflict'};
            if (!hidden.length) continue;
            clues.push(evidence);
            if (flags===value) candidate ??= {...evidence, kind:'safe'};
            if (flags+hidden.length===value) candidate ??= {...evidence, kind:'mine'};
        }
        if (candidate) return candidate;
        // A subset of two frontiers can be subtracted only when every unknown
        // around the first number is also an unknown around the second.
        for (const a of clues) for (const b of clues) {
            if (a===b || a.hidden.length > b.hidden.length ||
                Math.abs(a.source[0]-b.source[0])>2 || Math.abs(a.source[1]-b.source[1])>2) continue;
            const extra = b.hidden.filter(([r,c])=>!a.hidden.some(([x,y])=>x===r && y===c));
            if (extra.length !== b.hidden.length-a.hidden.length) continue;
            const mineCount = (b.value-b.flags)-(a.value-a.flags);
            const delta = {source:b.source, comparison:a.source, hidden:extra,
                larger:b.value-b.flags, smaller:a.value-a.flags};
            if (mineCount<0 || mineCount>extra.length) return {...delta,kind:'conflict'};
            if (extra.length && (mineCount===0 || mineCount===extra.length)) {
                candidate ??= {...delta,kind:mineCount===0?'safe':'mine'};
            }
        }
        return candidate;
    }
}
