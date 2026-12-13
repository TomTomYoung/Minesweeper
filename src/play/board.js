'use strict';
(() => {
    const $ = id => document.getElementById(id);
    const area = $('area'), grid = $('grid'), dialog = $('popup');
    const modes = {
        CLASSIC: {
            key: 'classic', icon: 'flag', title: '安全なマスをすべて開こう',
            rule: '数字は周囲8マスにある地雷の数です。旗の数が数字と一致したら、その数字を押して周りをまとめて開けます。'
        },
        RPG_SIMPLE: {
            key: 'simple', icon: 'enemy_slime', title: '鍵を取り、敵を全滅させよう',
            rule: '宝箱は見つけてからもう一度押すと開きます。敵を押して倒し、鍵を持って階段を押すと次の階へ進めます。剣はボーナスです。'
        },
        RPG_LAYERED: {
            key: 'layered', icon: 'chest_closed', title: '壁の下に隠れた鍵や階段を探そう',
            rule: '最初に見えた宝箱を押して装備を集めます。敵には剣、壁にはつるはしが必要です。剣がないときに敵を押すと終了です。覆いを外した後も地雷に注意。鍵があれば階段を使えます。'
        }
    };
    const names = { flag:'旗', mine:'地雷', enemy_slime:'敵', enemy_defeated:'倒した敵', wall:'壁',
        chest_closed:'宝箱', gold:'金貨', stairs:'階段', sword:'剣', pickaxe:'つるはし', key_gold:'鍵' };
    const path = icon => 'assets/v2/images/' + icon + '.png';
    const url = new URL(location.href);
    const memory = new Map();
    let run, mode, difficulty, tiles, marking, zoom, clue, hit, previousFlags;
    let ignoreContextUntil = 0;
    let sound = false, writable = true, last = performance.now(), action, focusIndex, gesture;
    const classic = () => mode === 'CLASSIC';
    const layered = () => mode === 'RPG_LAYERED';
    const slot = () => 'sweep.v1.' + mode + '.' + difficulty;
    const text = (id, s) => { $(id).textContent = s; };
    const message = s => text('message', s);
    const pad = n => String(n).padStart(2,'0');
    const time = seconds => pad(Math.floor(seconds/60)) + ':' + pad(seconds%60);
    const cellAt = (r,c) => tiles[r*run.config.cols+c];
    const started = () => !run.isFirstClick || run.level>1;
    const blocked = () => dialog.open || run.isGameOver || run.isTransitioning;

    function read(key) {
        if (memory.has(key)) return memory.get(key);
        try { return localStorage.getItem(key); }
        catch { writable = false; return null; }
    }
    function write(key, value) {
        memory.set(key,value);
        try {
            if (value === null) localStorage.removeItem(key);
            else localStorage.setItem(key,value);
        } catch { writable = false; }
    }
    function save() {
        if (!run) return;
        if (started() && !run.isGameOver && !run.isTransitioning) {
            write(slot(), JSON.stringify(Expedition.snapshot(run)));
        }
        text('save-state', writable ? 'モード・難易度ごとに自動保存' : '保存できないため、このページ内だけで保持します');
    }
    function record() {
        const key = slot() + '.best';
        const saved = read(key);
        let best = saved === null ? null : Number(saved);
        if (classic() && run.win && (best===null || run.timer < best)) {
            best = run.timer;
            write(key,String(best));
        }
        if (!classic() && run.level>best) {
            best = run.level;
            write(key,String(best));
        }
        text('record-label', classic() ? '最短記録' : '最深記録');
        text('record', best===null ? '—' : classic() ? time(best) : 'B' + best + 'F');
    }

    function effect(name) {
        if (!sound) return;
        const audio = new Audio('assets/v2/audio/' + name + '.wav');
        audio.volume = .28;
        audio.play().catch(() => {});
    }
    function image(id) {
        const img = new Image();
        img.src = path(id);
        img.alt = '';
        img.draggable = false;
        return img;
    }
    function advanceClock() {
        const now = performance.now();
        if (run && !blocked() && !document.hidden && run.updateTimer(now-last)) text('clock',time(run.timer));
        last = now;
    }
    function popup(heading, body, label, confirm, back = '戻る', help = false) {
        advanceClock();
        cancelGesture();
        save();
        text('heading',heading);
        text('body',body);
        text('confirm',label);
        text('dismiss',back);
        $('dismiss').hidden = !back;
        $('instructions').hidden = !help;
        action = confirm;
        dialog.showModal();
        dialog.scrollTop = 0;
        (back ? $('dismiss') : $('confirm')).focus({preventScroll:true});
    }
    function close() {
        dialog.close();
        last = performance.now();
    }
    $('confirm').onclick = () => { close(); action?.(); };
    $('dismiss').onclick = close;
    dialog.oncancel = e => { e.preventDefault(); close(); };

    function select(newMode, size, fresh = false) {
        if (run && !fresh) { advanceClock(); save(); }
        mode = newMode;
        difficulty = size;
        $('size').value = size;
        document.body.classList.toggle('rpg', !classic());
        for (const b of document.querySelectorAll('[data-mode]')) b.setAttribute('aria-pressed',b.dataset.mode === mode);
        const details = modes[mode];
        url.searchParams.set('mode',details.key);
        url.searchParams.set('size',size);
        try { history.replaceState(null,'',url); } catch {}
        $('mascot').src = path(details.icon);
        text('mission',details.title);
        text('rule',details.rule);
        if (fresh) write(slot(),null);
        const stored = read(slot());
        let notice;
        run = null;
        if (stored) {
            try {
                run = Expedition.restore(JSON.parse(stored),mode,size);
                notice = '前回の続きです。' + details.title + '。';
            } catch {
                notice = 'この盤面の保存データを読めませんでした。新しい盤面を開きます。';
            }
        }
        if (!run) run = Expedition.create(mode,size);
        prepare(notice);
    }

    function prepare(notice) {
        last = performance.now();
        cancelGesture();
        zoom = clue = hit = null;
        previousFlags = new Set();
        focusIndex = 0;
        setFlag(false);
        const {rows,cols} = run.config;
        grid.style.setProperty('--cols',cols);
        tiles = Array.from({length: rows*cols}, (_,i) => {
            const b = document.createElement('button');
            b.className = 'cell';
            b.dataset.index = i;
            b.tabIndex = i===0 ? 0 : -1;
            return b;
        });
        grid.replaceChildren(...tiles);
        resize();
        area.scrollTo(0,0);
        $('items').hidden = $('points').hidden = classic();
        $('hint').hidden = !classic();
        text('floor',classic() ? cols + ' × ' + rows : 'B' + run.level + 'F');
        text('stat-title',classic() ? '残りマス' : '階層');
        draw();
        record();
        save();
        message(notice || (layered() ? '初手は安全です。最初に見えた宝箱で剣とつるはしを集めましょう。' :
            '最初の1マスは安全です。長押し・右クリック・旗ボタンで目印を付けられます。'));
    }

    function resize() {
        const {cols, rows} = run.config;
        const fitWidth = Math.floor((area.clientWidth-10-(cols-1))/cols);
        const fitHeight = Math.floor((parseFloat(getComputedStyle(area).maxHeight)-10-(rows-1))/rows);
        const fit = Math.min(fitWidth,fitHeight);
        const px = zoom === 'fit' ? Math.max(7,fit) : zoom || Math.max(cols===9 ? 27 : 31, Math.min(54,fit));
        grid.style.setProperty('--cell',px+'px');
        $('minus').disabled = px<=16;
        $('plus').disabled = px>=64;
    }
    function scale(delta) {
        const old = grid.offsetWidth;
        const cx = (area.scrollLeft+area.clientWidth/2)/Math.max(area.clientWidth,old);
        const cy = (area.scrollTop+area.clientHeight/2)/Math.max(area.clientHeight,grid.offsetHeight);
        zoom = delta ? Math.max(16,Math.min(64,parseFloat(grid.style.getPropertyValue('--cell'))+delta)) : 'fit';
        resize();
        area.scrollLeft = cx*grid.offsetWidth-area.clientWidth/2;
        area.scrollTop = cy*grid.offsetHeight-area.clientHeight/2;
    }

    function tileView(v, index) {
        if (!v.isRevealed) return { type:v.isFlagged?'flagged':'closed', icon:v.isFlagged?'flag':null };
        const kind = v.baseType || v.viewType;
        const cover = v.coverType;
        const taken = v.state===2 || v.collected;
        const icon = kind==='treasure' ? (taken ? (v.treasureContent==='key'?'key_gold':v.treasureContent) : 'chest_closed') :
            kind==='enemy' ? (taken ? 'enemy_defeated':'enemy_slime') :
            ['mine','stairs','wall'].includes(kind) ? kind : null;
        const type = index===hit ? 'hit' : previousFlags.has(index) && kind!=='mine' ? 'wrong' : 'exposed';
        const top = cover==='enemy' ? 'enemy_slime' : cover;
        return { type, icon:top||icon, under:top && v.showUnderCover ? icon : null,
            n: (!top || v.showUnderCover) && !['wall','mine'].includes(kind) ? v.neighborMines : 0 };
    }
    function draw() {
        const {cols,mines} = run.config;
        let remaining = -mines;
        const model = run.boardModel;
        tiles.forEach((button,index) => {
            const r = Math.floor(index/cols), c = index%cols;
            const v = model.getViewState(r,c);
            if (!v.isRevealed) remaining++;
            const {type,icon,under,n} = tileView(v,index);
            const key = [type,icon,under,n].join('/');
            if (button.dataset.view===key) return;
            button.dataset.view = key;
            button.className = 'cell ' + type;
            button.dataset.n = n || '';
            button.replaceChildren();
            let label = type==='closed' ? '未開封' : '空白';
            if (icon) {
                label = names[icon];
                button.append(image(icon));
                if (under) {
                    const sub = image(under);
                    sub.className = 'under';
                    button.append(sub);
                    label += 'の下に' + names[under];
                }
            }
            if (n) {
                const number = document.createElement(icon ? 'sup' : 'span');
                number.textContent = n;
                button.append(number);
                label = (icon ? label+'、' : '') + '周囲に地雷' + n + '個';
            }
            if (type==='wrong') label += '、誤った旗';
            if (type==='hit') label += '、失敗したマス';
            button.setAttribute('aria-label',(r+1)+'行'+(c+1)+'列 '+label);
        });
        text('flags',run.flagsLeft);
        text('clock',time(run.timer));
        text('stat',classic() ? Math.max(0,remaining) : 'B'+run.level+'F');
        text('total',run.totalScore);
        if (!classic()) {
            const item = (icon,value) => {
                const tag = document.createElement('span');
                tag.append(image(icon), names[icon]+' '+value);
                return tag;
            };
            const tags = [item('key_gold',run.hasKey?'あり':'なし')];
            if (layered()) tags.push(item('sword',run.inventory.swords),item('pickaxe',run.inventory.pickaxes));
            else tags.push(item('enemy_slime',run.enemiesDefeated+'/'+run.totalEnemies));
            $('items').replaceChildren(...tags, '得点 '+run.totalScore);
        }
        for (const id of ['open','flag','pause','hint']) $(id).disabled = run.isGameOver || run.isTransitioning;
        text('new',run.isGameOver ? 'もう一度' : '最初から');
    }

    function setFlag(value) {
        marking = value;
        $('open').setAttribute('aria-pressed',!value);
        $('flag').setAttribute('aria-pressed',value);
        grid.classList.toggle('marking',value);
    }
    function clearClue() {
        if (clue) for (const button of grid.querySelectorAll('.clue,.target')) button.classList.remove('clue','target');
        clue = null;
    }
    function hint() {
        clearClue();
        if (run.isFirstClick) { message('最初はどこを開いても安全です。'); return; }
        const cells = run.boardModel.getViewData().map(row => row.map(v =>
            v.isRevealed ? v.neighborMines : v.isFlagged ? 'flag' : '?'));
        clue = Expedition.clue(cells);
        if (!clue) { message('単独の数字と2つの範囲の差からは、次の手が決まりません。別の場所を調べてください。'); return; }
        const {source,hidden,kind,flags,value} = clue;
        const origin = cellAt(...source);
        origin.classList.add('clue');
        if (clue.comparison) cellAt(...clue.comparison).classList.add('clue');
        for (const pos of hidden) cellAt(...pos).classList.add('target');
        origin.scrollIntoView({block:'nearest',inline:'nearest'});
        const reason = kind==='conflict' ? '旗の数と数字が合いません。周りの旗を確認してください。' :
            kind==='mine' ? '旗が正しければ、枠内の残り'+hidden.length+'マスはすべて地雷です。' :
            '旗が正しければ、枠内の残り'+hidden.length+'マスを開けられます。';
        if (clue.comparison) {
            message('黄色の2マスで、旗を引いた残りの地雷数の差は' +
                clue.larger+'−'+clue.smaller+'＝'+(clue.larger-clue.smaller)+'。'+reason);
            return;
        }
        message((source[0]+1)+'行'+(source[1]+1)+'列は「'+value+'」、周囲の旗は'+flags+'本。'+reason);
    }

    function describe(result,r,c) {
        const events = result.events || [];
        if (events.includes('GENERATION_FAILED')) return '配置が決まりませんでした。別の位置を開いてください。';
        if (result.progression?.reason==='KEY_REQUIRED') return 'この階の鍵が必要です。宝箱を探してください。';
        if (result.progression?.reason==='ENEMIES_REMAIN') return '残りの敵は'+(run.totalEnemies-run.enemiesDefeated)+'体です。';
        if (events.includes('ITEM_KEY')) return '鍵を手に入れました。' + (!layered() && run.enemiesDefeated<run.totalEnemies ? '敵をすべて倒して階段へ。' : '階段から次の階へ進めます。');
        if (events.includes('ITEM_PICKAXE')) return 'つるはしを手に入れました。壁の下は未開封に戻ります。';
        if (events.includes('ITEM_SWORD')) return layered() ? '剣を手に入れました。敵を押すと1本消費します。' : '剣を手に入れました。＋50点';
        if (events.includes('PICKAXE_REQUIRED')) return '壁の下を調べるには、宝箱のつるはしが必要です。';
        if (events.includes('WALL_REMOVED')) return '壁を取り除きました。下のマスには地雷の可能性があります。';
        if (events.includes('ENEMY_DEFEATED')) return '敵を倒しました。＋50点' + (layered()?'　下は未開封です。':'');
        if (result.scoreEvents?.length) return '金貨を手に入れました。＋'+run.config.treasurePoints+'点';
        const v = run.boardModel.getViewState(r,c);
        if (v.isFlagged) return '旗を外してから開いてください。';
        if ((v.baseType||v.viewType)==='treasure' && !v.collected && v.state!==2) return '宝箱を発見。もう一度押して開けます。';
        if (layered() && !run.inventory.swords && !run.enemiesDefeated) return '先に宝箱を開けてください。剣がない状態で敵を押すと終了します。';
        return modes[mode].title + '。';
    }

    function play(index, flag) {
        if (blocked()) return;
        advanceClock();
        clearClue();
        const {cols} = run.config;
        const row = Math.floor(index/cols), col = index%cols;
        if (flag) {
            const result = run.handleCellRightClick(row,col);
            if (result.success) {
                effect('flag_toggle');
                message(result.flagsDelta>0 ? '旗を外しました。' : '旗を立てました。もう一度同じ操作で外せます。');
            } else message(run.isFirstClick ? '最初の1マスは「開く」を選んでください。' :
                run.boardModel.getCell(row,col).isRevealed ? '開いたマスには旗を立てられません。' : '旗を使い切りました。ほかの旗を確認してください。');
        } else {
            const flags = tiles.filter(b=>b.classList.contains('flagged'));
            const result = run.handleCellClick(row,col);
            if (run.isGameOver) {
                if (!run.win) {
                    previousFlags = new Set(flags.map(b=>Number(b.dataset.index)));
                    hit = run.failure ? run.failure.row*cols+run.failure.col : index;
                }
                draw();
                record();
                write(slot(),null);
                effect(run.win?'victory':'explosion');
                const title = run.win ? '全マスクリア' : result.events.includes('SWORD_REQUIRED') ? '剣が足りません' : '地雷を踏みました';
                const summary = time(run.timer) + '　得点 ' + run.totalScore;
                message(title + '　' + summary);
                popup(title,summary,'もう一度',restart,'盤面を見る');
                return;
            }
            if (run.isTransitioning) {
                effect('next_floor');
                run.advanceLevel();
                run = Expedition.create(mode,difficulty,run.level,run.totalScore);
                prepare('地下'+run.level+'階に到着。鍵と装備はこの階で集め直します。');
                return;
            }
            const event = result.events[0];
            effect(({ ITEM_KEY:'pickup', ITEM_SWORD:'pickup', ITEM_PICKAXE:'pickup',
                CELL_UPDATED:'chest_open', ENEMY_DEFEATED:'enemy_defeat' })[event] || 'cell_open');
            message(describe(result,row,col));
        }
        draw();
        save();
    }

    function restart() { select(mode,difficulty,true); }
    function pause() {
        if (!blocked()) popup('一時停止', (classic() ? '通常　' : '地下'+run.level+'階　') + time(run.timer),'再開する',null,null);
    }
    function focusAt(index) {
        tiles[focusIndex].tabIndex = -1;
        focusIndex = index;
        tiles[index].tabIndex = 0;
        tiles[index].focus({preventScroll:true});
    }
    function cancelGesture() {
        if (gesture) clearTimeout(gesture.timer);
        gesture = null;
    }
    grid.addEventListener('pointerdown',e => {
        const button = e.target.closest('.cell');
        if (e.pointerType==='mouse' && e.button===2) ignoreContextUntil = 0;
        if (gesture) { cancelGesture(); return; }
        if (!button || blocked() || e.button!==0 || !e.isPrimary) return;
        const index = Number(button.dataset.index);
        const press = gesture = {id:e.pointerId,x:e.clientX,y:e.clientY,index};
        if (e.pointerType!=='mouse') ignoreContextUntil = performance.now()+1000;
        else ignoreContextUntil = 0;
        if (e.pointerType!=='mouse') press.timer = setTimeout(() => {
            press.long = true;
            play(index,true);
        },480);
    });
    window.addEventListener('pointermove',e => {
        if (gesture?.id===e.pointerId && Math.hypot(e.clientX-gesture.x,e.clientY-gesture.y)>9) cancelGesture();
    });
    window.addEventListener('pointerup',e => {
        const press = gesture;
        if (press?.id!==e.pointerId) return;
        cancelGesture();
        if (!press.long && document.elementFromPoint(e.clientX,e.clientY)?.closest('.cell')===tiles[press.index]) {
            focusAt(press.index);
            play(press.index,marking);
        }
    });
    window.addEventListener('pointercancel',cancelGesture);
    grid.addEventListener('contextmenu',e => {
        e.preventDefault();
        const cell = e.target.closest('.cell');
        if (cell && e.pointerType!=='touch' && !gesture && performance.now()>ignoreContextUntil) play(Number(cell.dataset.index),true);
    });
    grid.addEventListener('click',e => {
        const cell = e.target.closest('.cell');
        if (cell && !e.detail) play(Number(cell.dataset.index),false);
    });
    grid.addEventListener('keydown',e => {
        const index = Number(e.target.closest('.cell').dataset.index);
        const cols = run.config.cols;
        if (e.code==='KeyF') {
            e.preventDefault();
            if (!e.repeat) play(index,true);
            return;
        }
        const step = { ArrowUp:-cols, ArrowDown:cols, ArrowLeft:-1, ArrowRight:1 }[e.key];
        if (!step) return;
        e.preventDefault();
        if ((step===-1 && index%cols===0) || (step===1 && index%cols===cols-1) || !tiles[index+step]) return;
        focusAt(index+step);
        tiles[index+step].scrollIntoView({block:'nearest',inline:'nearest'});
    });

    $('open').onclick = () => { setFlag(false); message('開くモード。旗の付いたマスは保護されます。'); };
    $('flag').onclick = () => { setFlag(true); message('旗モード。未開封のマスを押して旗を切り替えます。'); };
    $('new').onclick = () => {
        if (!started() || run.isGameOver) restart();
        else popup('この盤面をやり直しますか？','このモード・難易度の途中記録を消して最初から遊びます。','やり直す',restart);
    };
    $('size').onchange = e => select(mode,e.target.value);
    for (const b of document.querySelectorAll('[data-mode]')) b.onclick = () => {
        if (b.dataset.mode!==mode) select(b.dataset.mode,difficulty);
    };
    $('sound').onclick = () => {
        sound = !sound;
        text('sound',sound?'音 ON':'音 OFF');
        $('sound').setAttribute('aria-pressed',sound);
        effect('ui_click');
    };
    $('pause').onclick = pause;
    $('help').onclick = () => popup('遊び方',modes[mode].rule,'閉じる',null,null,true);
    $('hint').onclick = hint;
    $('plus').onclick = () => scale(6);
    $('minus').onclick = () => scale(-6);
    $('fit').onclick = () => scale(0);
    window.addEventListener('resize',resize);
    window.addEventListener('keydown',e => {
        if (e.code==='KeyP' && !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey) {
            if (dialog.open && $('heading').textContent==='一時停止') close();
            else pause();
        }
    });
    window.addEventListener('blur',cancelGesture);
    window.addEventListener('pagehide',save);
    document.addEventListener('visibilitychange',() => {
        if (document.hidden && started()) pause();
        last = performance.now();
    });
    const size = url.searchParams.get('size');
    select(Expedition.modes.find(m=>modes[m].key===url.searchParams.get('mode')) || 'CLASSIC',
        Expedition.sizes.includes(size) ? size : 'easy');
    setInterval(advanceClock,250);
})();
