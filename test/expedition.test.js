const test = require('node:test');
const assert = require('node:assert/strict');
const {loadScripts} = require('./helpers/load-scripts');
const {loadGame, installBoard, config} = require('./helpers/game-context');

function game() {
    let seed = 342;
    const model = loadGame({Math:Object.assign(Object.create(Math),{
        random:()=> (seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296
    })});
    loadScripts(model.context,['src/play/Expedition.js']);
    return {model, expedition:model.get('Expedition')};
}

function roundTrip(expedition, run, difficulty) {
    const snapshot = JSON.stringify(expedition.snapshot(run));
    const copy = expedition.restore(JSON.parse(snapshot),run.mode,difficulty);
    assert.equal(JSON.stringify(expedition.snapshot(copy)),snapshot);
    assert.equal(JSON.stringify(copy.boardModel.getViewData()),JSON.stringify(run.boardModel.getViewData()));
    for (const key of ['hasKey','hasSword','flagsLeft','timer','elapsedMS','enemiesDefeated','level','score','totalScore']) {
        assert.equal(copy[key],run[key],key);
    }
    assert.deepEqual(copy.inventory,run.inventory);
    return copy;
}

test('restore nine preset boards with flags and recomputed counts, then continue playing', () => {
    const {expedition} = game();
    for (const mode of expedition.modes) for (const difficulty of expedition.sizes) {
        const run = expedition.create(mode,difficulty);
        run.handleCellClick(0,0);
        run.updateTimer(3134);
        const i = run.boardData.flat().findIndex(c=>c.isMine && !c.isRevealed);
        const row = Math.floor(i/run.config.cols), col = i%run.config.cols;
        assert.ok(run.handleCellRightClick(row,col).success);
        const copy = roundTrip(expedition,run,difficulty);
        assert.ok(copy.handleCellRightClick(row,col).success);
        assert.equal(copy.flagsLeft,run.config.mines);
        if (mode==='CLASSIC') {
            for (let y=0;y<copy.config.rows;y++) for(let x=0;x<copy.config.cols;x++) {
                const cell = copy.boardModel.getCell(y,x);
                if (!cell.isMine && !cell.isRevealed) copy.handleCellClick(y,x);
            }
            assert.ok(copy.win);
            assert.equal(expedition.snapshot(copy),null);
        }
    }
});

test('a restored RPG keeps spent tools, collected rewards, defeated enemies and stairs', () => {
    const {expedition} = game();
    for (const mode of ['RPG_SIMPLE','RPG_LAYERED']) {
        let run = expedition.create(mode,'easy',2,120);
        run.handleCellClick(4,4);
        const visit = predicate => {
            run.boardData.forEach((row,r)=>row.forEach((cell,c)=>{
                if (predicate(cell)) {
                    if (!cell.isRevealed && !cell.cover && !cell.isEnemy) run.handleCellClick(r,c);
                    run.handleCellClick(r,c);
                }
            }));
        };
        visit(cell=>['sword','pickaxe'].includes(cell.base?.content));
        visit(cell=>cell.isEnemy || cell.isWall);
        run = roundTrip(expedition,run,'easy');
        visit(cell=>cell.isTreasure);
        run = roundTrip(expedition,run,'easy');
        assert.ok(run.hasKey);
        assert.equal(run.enemiesDefeated,2);
        const points = run.totalScore;
        visit(cell=>cell.isTreasure);
        assert.equal(run.totalScore,points);
        visit(cell=>cell.isStairs);
        assert.ok(run.isTransitioning);
        assert.equal(expedition.snapshot(run),null);
        assert.ok(run.advanceLevel());
        const next = expedition.create(mode,'easy',run.level,run.totalScore);
        const copy = roundTrip(expedition,next,'easy');
        assert.equal(copy.level,3);
        assert.equal(copy.score,0);
        assert.equal(copy.totalScore,points);
        assert.equal(copy.hasKey,false);
        assert.ok(copy.isFirstClick);
    }
});

test('bad saves cannot replace cells with unknown kinds or fabricate missing mines', () => {
    const {expedition} = game();
    const run = expedition.create('CLASSIC','easy');
    run.handleCellClick(4,4);
    const read = data => expedition.restore(data,'CLASSIC','easy');
    for (const invalid of [null,{}, {v:1,level:1,board:'bad'}]) assert.throws(()=>read(invalid));
    const state = expedition.snapshot(run);
    assert.throws(()=>expedition.restore(state,'CLASSIC','hard'));
    assert.throws(()=>expedition.restore(state,'RPG_SIMPLE','easy'));
    const mine = state.board.flat().find(c=>c[0]==='mine');
    mine[0]='alien';
    assert.throws(()=>read(state));
    mine[0]='normal';
    assert.throws(()=>read(state));
});

test('a wrong flag followed by a chord marks the actual mine before revealAll', () => {
    const {model} = game();
    const run = new (model.get('GameSession'))(config({rows:1,cols:3,mines:1}),1,0,0,'CLASSIC');
    run.start();
    const board = [[new (model.get('MineLogicCell'))(),new (model.get('NumberLogicCell'))(),new (model.get('EmptyLogicCell'))()]];
    board[0][1].neighborMines = 1;
    installBoard(model,run,board);
    run.handleCellClick(0,1);
    run.handleCellRightClick(0,2);
    run.handleCellClick(0,1);
    assert.ok(run.isGameOver && !run.win);
    assert.equal(run.failure.row,0);
    assert.equal(run.failure.col,0);
});

test('classic clue distinguishes a forced mine, safe opening, contradiction and insufficient evidence', () => {
    const {expedition} = game();
    assert.equal(expedition.clue([[1,'?']]).kind,'mine');
    assert.equal(expedition.clue([['flag',1,'?']]).kind,'safe');
    assert.equal(expedition.clue([['flag',1,'flag']]).kind,'conflict');
    assert.equal(expedition.clue([['?',1,'?']]),undefined);
});

test('subtracting two visible frontiers proves safe squares and mines even with no direct clue', () => {
    const {expedition} = game();
    const forced = expedition.clue([['?','?','?'],[1,2,1]]);
    assert.equal(forced.kind,'mine');
    assert.equal(JSON.stringify(forced.hidden),'[[0,2]]');
    assert.equal(forced.larger-forced.smaller,1);
    const safe = expedition.clue([['?','?','?'],[1,1,1]]);
    assert.equal(safe.kind,'safe');
    assert.equal(JSON.stringify(safe.hidden),'[[0,2]]');
    assert.equal(safe.larger-safe.smaller,0);
    // Two overlapping but non-nested pairs cannot be subtracted.
    assert.equal(expedition.clue([['?','?','?'],[1,'flag',1]]).kind,'safe');
    assert.equal(expedition.clue([['?','?','?'],[2,'flag',2]]),undefined);
});
