// 지출품의서 사진 순서 — 놓은 **직후**의 상태 일관성 검사
//   실행: node scripts/check-photo-drag.mjs
//
// 무엇을 막는가: liftDrop 은 예전에 배열 변경(splice)과 다시 그리기를
//   `setTimeout(finish, 190)` 안에서 했다. 그 190ms 동안
//     · 배열은 옛 순서, DOM 은 새 순서 — **둘이 어긋난 채로 열려 있다**
//     · 그 사이 ✕(removePhoto)나 사진 추가가 끼어들면 from/to 가 이미 낡은 인덱스라
//       **엉뚱한 사진이 옮겨진다**
//     · 새 pointerdown 은 낡은 dataset.idx 를 읽어 다른 사진을 집는다
//   지출품의서 증빙은 순서가 곧 항목 대응이라(1번 사진 = 1번 항목) 조용히 틀리면
//   알아채기 어렵다. 사진이 사라지지 않아 더 안 보인다.
//
// ★검사 방식: 소스에서 liftDrop 을 **잘라 와서** 가짜 DOM 으로 실제로 돌린다.
//   베끼면 사본이 낡아 '검사만 통과'가 된다(check-photo-probe 와 같은 규칙).
//   ★이 저장소는 CRLF 일 수 있다(§8-9) — 줄바꿈에 기대지 않게 짰다.
import assert from 'node:assert';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../public/js/features/photos.js', import.meta.url), 'utf8');

const grab = (name) => {
    const i = src.search(new RegExp(`^function ${name}\\(`, 'm'));
    assert.ok(i >= 0, `${name} 을 못 찾았다 — 지워졌거나 검사가 낡았다`);
    const m = /\r?\n\}/.exec(src.slice(i));
    assert.ok(m, `${name} 의 끝을 못 찾았다`);
    return src.slice(i, i + m.index + m[0].length);
};

// 가짜 타일 — liftDrop 이 실제로 만지는 것만 갖춘다
const tile = (name) => ({
    name,
    style: {},
    removed: false,
    getBoundingClientRect: () => ({ left: 10, top: 20, width: 100, height: 100 }),
    remove() { this.removed = true; },
});

// 사진 n장을 올려 두고 `from` 번째를 집어 `to` 자리에 놓은 상황을 만든다.
//   DOM 순서(dragTiles)는 이미 놓을 자리로 옮겨진 뒤다 — liftHover 가 하는 일이라 여기선 전제.
function scene(names, from, to) {
    const arr = [...names];
    const ph = tile(names[from]);
    const order = names.filter((_, i) => i !== from).map(tile);
    order.splice(to, 0, ph);                       // placeholder 가 최종 자리에 가 있다
    const ghost = tile('ghost');
    const timers = [];
    const ctx = {
        arr, ph, ghost, order, renders: 0,
        drag: { type: 'exp', idx: from, ph, ghost },
        getPhotoArr: (t) => (t === 'exp' ? ctx.arr : null),
        dragTiles: () => ctx.order,
        renderPhotos: () => { ctx.renders++; },
        noMotion: () => false,
        setTimeout: (fn, ms) => { timers.push(fn); return timers.length; },
        drain: () => { while (timers.length) timers.shift()(); },
    };
    const { liftDrop } = new Function('ctx', `
        // ★ctx 를 그때그때 읽는다 — 만들 때 값을 붙잡아 두면 검사가 뒤에서 바꾼
        //   noMotion/order 가 안 먹어서 조용히 초록이 된다(⑦이 그렇게 통과했었다).
        const getPhotoArr = (t) => ctx.getPhotoArr(t), dragTiles = (t) => ctx.dragTiles(t),
              renderPhotos = (t) => ctx.renderPhotos(t), noMotion = () => ctx.noMotion(),
              setTimeout = (fn, ms) => ctx.setTimeout(fn, ms);
        let _drag = ctx.drag;
        ${grab('liftDrop')}
        return { liftDrop };`)(ctx);
    ctx.liftDrop = liftDrop;
    return ctx;
}

const names = (ts) => ts.map((t) => t.name);

// ── ① 기본: 첫 장을 맨 뒤로 (타이밍과 무관한 '결과' 자체) ─────
{
    const s = scene(['A', 'B', 'C'], 0, 2);
    s.liftDrop();
    s.drain();                                     // 언제 반영되든 결과는 같아야 한다
    assert.deepStrictEqual(s.arr, ['B', 'C', 'A'],
        `★놓은 결과가 배열에 안 맞다: ${s.arr}`);
}

// ── ② ★상태 변경이 **동기**여야 한다 ─────────────────────────
//   liftDrop 이 돌아온 순간 배열과 화면이 이미 맞아 있어야 한다.
//   애니메이션 타이머 안에서 배열을 만지면 아래가 빨개진다.
{
    const s = scene(['A', 'B', 'C'], 0, 2);
    s.liftDrop();                                  // 타이머는 아직 안 돌린다
    assert.deepStrictEqual(s.arr, ['B', 'C', 'A'],
        `★배열 변경이 애니메이션 타이머 뒤로 밀려 있다(현재 ${s.arr}) — 그 사이 배열과 DOM 이\n`
        + '  어긋난 채라 삭제·추가·새 끌기가 끼어들면 엉뚱한 사진이 옮겨진다');
    assert.strictEqual(s.renders, 1,
        `★다시 그리기가 타이머 뒤로 밀려 있다(호출 ${s.renders}회) — 낡은 dataset.idx 가 남아\n`
        + '  190ms 안에 다른 사진을 집으면 그 사진이 아니라 옆 사진이 잡힌다');
    s.drain();
    assert.deepStrictEqual(s.arr, ['B', 'C', 'A'],
        `★타이머가 배열을 한 번 더 만진다: ${s.arr}`);
}

// ── ③ ★놓은 직후 190ms 안에 지워도 순서가 안 깨진다 ──────────
//   실사용 흐름 그대로다: 옮겨 놓고 곧바로 필요 없는 장을 ✕ 로 뺀다.
{
    const s = scene(['A', 'B', 'C'], 0, 2);        // 놓으면 [B, C, A]
    s.liftDrop();
    s.arr.splice(0, 1);                            // removePhoto('exp', 0) — B 를 뺀다
    s.drain();                                     // 이제야 애니메이션 타이머가 돈다
    assert.deepStrictEqual(s.arr, ['C', 'A'],
        `★놓은 직후 삭제가 끼어들자 순서가 깨졌다: ${s.arr} (기대 C,A)\n`
        + '  낡은 from/to 로 splice 가 한 번 더 돌면 남는 사진도 순서도 달라진다');
}

// ── ④ 놓은 직후 추가가 끼어들어도 마찬가지 ────────────────────
{
    const s = scene(['A', 'B', 'C'], 2, 0);        // 놓으면 [C, A, B]
    s.liftDrop();
    s.arr.push('D');                               // addExpPhotos 가 끝났다
    s.drain();
    assert.deepStrictEqual(s.arr, ['C', 'A', 'B', 'D'],
        `★놓은 직후 추가가 끼어들자 순서가 깨졌다: ${s.arr}`);
}

// ── ⑤ 제자리에 놓으면 배열을 건드리지 않는다 ──────────────────
{
    const s = scene(['A', 'B', 'C'], 1, 1);
    s.liftDrop();
    s.drain();
    assert.deepStrictEqual(s.arr, ['A', 'B', 'C'], `★제자리인데 순서가 바뀐다: ${s.arr}`);
}

// ── ⑥ 고스트는 결국 지워진다 — 화면에 남으면 위를 덮는다(§4.19) ──
{
    const s = scene(['A', 'B', 'C'], 0, 2);
    s.liftDrop();
    s.drain();
    assert.ok(s.ghost.removed, '★따라다니던 고스트가 화면에 남는다 — z-index 20000 이라 위를 덮는다');
}

// ── ⑦ 동작 줄이기면 타이머 없이 즉시 정리한다 ────────────────
//   ★CSS 미디어쿼리로는 못 끈다 — 전환을 JS 가 인라인 style 로 박기 때문(styles.css 주석 참고).
{
    const s = scene(['A', 'B', 'C'], 0, 2);
    s.noMotion = () => true;
    s.liftDrop();
    assert.ok(s.ghost.removed,
        '★동작 줄이기인데도 고스트를 애니메이션 타이머로 지운다 — 감소 요청이 무시된다');
    assert.deepStrictEqual(s.arr, ['B', 'C', 'A'], `★동작 줄이기에서 순서가 다르다: ${s.arr}`);
}

// ── ⑧ placeholder 를 잃어도 배열을 망가뜨리지 않는다 ──────────
//   (드래그 중 다시 그려져 노드가 사라진 경우 — indexOf 가 -1 이 된다)
{
    const s = scene(['A', 'B', 'C'], 0, 2);
    s.order = s.order.filter((t) => t !== s.ph);   // placeholder 가 사라졌다
    s.liftDrop();
    s.drain();
    assert.deepStrictEqual(s.arr, ['A', 'B', 'C'],
        `★놓을 자리를 잃었는데 배열을 건드린다: ${s.arr} — 아무것도 안 하는 쪽이 안전하다`);
}

console.log('check-photo-drag OK — 동기 확정 · 직후 삭제/추가와 무경합 · 제자리 무변경'
    + ' · 고스트 정리 · 동작 줄이기 · placeholder 유실');
