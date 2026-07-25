/**
 * Blackjack — Telegram Mini App
 * game.js: all game logic, rendering, Telegram + Supabase integration
 */

(function () {
  'use strict';

  // ── Supabase config ─────────────────────────────────────────
  // Replace these two values with your own from:
  //   Supabase Dashboard → Project Settings → API
  const SUPABASE_URL      = 'https://YOUR_PROJECT.supabase.co';
  const SUPABASE_ANON_KEY = 'YOUR_ANON_KEY';
  console.log('here we go again')
  // Minimal Supabase REST helper (no npm needed)
  const db = {
    
    async getPlayer(userId) {
      const res = await fetch(
        `${SUPABASE_URL}/rest/v1/players?user_id=eq.${userId}&select=*`,
        { headers: supaHeaders() }
      );
      const rows = await res.json();
      return rows[0] || null;
    },

    async upsertPlayer(userId, username, fields) {
      await fetch(`${SUPABASE_URL}/rest/v1/players`, {
        method: 'POST',
        headers: { ...supaHeaders(), 'Prefer': 'resolution=merge-duplicates' },
        body: JSON.stringify({ user_id: userId, username, ...fields }),
      });
    },
  };

  function supaHeaders() {
    return {
      'apikey':        SUPABASE_ANON_KEY,
      'Authorization': `Bearer ${SUPABASE_ANON_KEY}`,
      'Content-Type':  'application/json',
    };
  }

  // ── Telegram WebApp integration ─────────────────────────────
  const tg = window.Telegram && window.Telegram.WebApp ? window.Telegram.WebApp : null;

  if (tg) {
    try {
      tg.ready();
      tg.expand();
      if (tg.setHeaderColor)        { try { tg.setHeaderColor('#0a3626');     } catch (e) {} }
      if (tg.setBackgroundColor)    { try { tg.setBackgroundColor('#0a3626'); } catch (e) {} }
      if (tg.disableVerticalSwipes) { try { tg.disableVerticalSwipes();       } catch (e) {} }
    } catch (e) {}
  }

  function haptic(kind) {
    if (!tg || !tg.HapticFeedback) return;
    try {
      if      (kind === 'select')  tg.HapticFeedback.selectionChanged();
      else if (kind === 'success') tg.HapticFeedback.notificationOccurred('success');
      else if (kind === 'error')   tg.HapticFeedback.notificationOccurred('error');
      else if (kind === 'warning') tg.HapticFeedback.notificationOccurred('warning');
      else                         tg.HapticFeedback.impactOccurred(kind || 'light');
    } catch (e) {}
  }

  // ── Telegram user identity ───────────────────────────────────
  const tgUser = tg && tg.initDataUnsafe && tg.initDataUnsafe.user
    ? tg.initDataUnsafe.user
    : { id: 0, username: 'local_test' };   // fallback for local browser testing

  // ── Persistence (Supabase → in-memory fallback) ──────────────
  let balance  = 1000;
  let gamesPlayed = 0;
  let gamesWon    = 0;

  async function loadBalance(cb) {
    if (tgUser.id === 0) { cb(); return; }   // local dev — skip DB
    try {
      const player = await db.getPlayer(tgUser.id);
      if (player) {
        balance     = player.balance;
        gamesPlayed = player.games;
        gamesWon    = player.wins;
      } else {
        // First visit — create the row
        await db.upsertPlayer(tgUser.id, tgUser.username || null, {
          balance: 1000, games: 0, wins: 0,
        });
      }
    } catch (err) {
      console.warn('Supabase load failed, using defaults:', err);
    }
    cb();
  }

  async function saveBalance(won) {
    if (tgUser.id === 0) return;   // local dev — skip DB
    gamesPlayed++;
    if (won) gamesWon++;
    try {
      await db.upsertPlayer(tgUser.id, tgUser.username || null, {
        balance: balance,
        games:   gamesPlayed,
        wins:    gamesWon,
      });
    } catch (err) {
      console.warn('Supabase save failed:', err);
    }
  }

  // ── Deck & shoe ─────────────────────────────────────────────
  const SUITS = [
    { s: '♠', red: false },
    { s: '♥', red: true  },
    { s: '♦', red: true  },
    { s: '♣', red: false },
  ];
  const RANKS = ['A','2','3','4','5','6','7','8','9','10','J','Q','K'];

  let shoe = [];

  function freshShoe() {
    shoe = [];
    for (let d = 0; d < 6; d++) {
      for (const suit of SUITS) {
        for (const r of RANKS) {
          shoe.push({ r, s: suit.s, red: suit.red });
        }
      }
    }
    // Fisher-Yates shuffle
    for (let i = shoe.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [shoe[i], shoe[j]] = [shoe[j], shoe[i]];
    }
  }

  function draw() {
    if (shoe.length < 20) freshShoe();
    return shoe.pop();
  }

  // ── Hand value ───────────────────────────────────────────────
  function handValue(cards) {
    let total = 0, aces = 0;
    for (const c of cards) {
      if      (c.r === 'A')                   { aces++; total += 11; }
      else if (['K', 'Q', 'J'].includes(c.r)) { total += 10; }
      else                                     { total += parseInt(c.r, 10); }
    }
    while (total > 21 && aces > 0) { total -= 10; aces--; }
    return total;
  }

  function isBlackjack(cards) {
    return cards.length === 2 && handValue(cards) === 21;
  }

  // ── DOM refs ─────────────────────────────────────────────────
  const el = {
    balanceNum:  document.getElementById('balanceNum'),
    betNum:      document.getElementById('betNum'),
    dealerCards: document.getElementById('dealerCards'),
    playerCards: document.getElementById('playerCards'),
    dealerScore: document.getElementById('dealerScore'),
    playerScore: document.getElementById('playerScore'),
    banner:      document.getElementById('banner'),
    actions:     document.getElementById('actions'),
    hint:        document.getElementById('hint'),
    chipRail:    document.getElementById('chipRail'),
  };

  // ── Game state ───────────────────────────────────────────────
  let bet = 0, playerHand = [], dealerHand = [], state = 'betting';

  // ── Card element factory ─────────────────────────────────────
  function cardEl(c, hidden) {
    const d = document.createElement('div');
    d.className = 'card' + (hidden ? ' back' : (c.red ? ' red' : ''));
    if (!hidden) {
      d.innerHTML =
        `<div class="corner">${c.r}<br>${c.s}</div>` +
        `<div class="pip">${c.s}</div>` +
        `<div class="corner bottom">${c.r}<br>${c.s}</div>`;
    }
    return d;
  }

  // ── Render helpers ───────────────────────────────────────────
  function renderHands(revealDealer) {
    el.playerCards.innerHTML = '';
    playerHand.forEach(c => el.playerCards.appendChild(cardEl(c, false)));

    el.dealerCards.innerHTML = '';
    dealerHand.forEach((c, i) =>
      el.dealerCards.appendChild(cardEl(c, !revealDealer && i === 1))
    );

    el.playerScore.textContent = playerHand.length ? handValue(playerHand) : '—';
    if (!dealerHand.length) {
      el.dealerScore.textContent = '—';
    } else if (revealDealer) {
      el.dealerScore.textContent = handValue(dealerHand);
    } else {
      el.dealerScore.textContent = handValue([dealerHand[0]]) + ' + ?';
    }
  }

  function renderBalance() {
    el.balanceNum.textContent = balance;
    el.betNum.textContent = bet;
  }

  function setBanner(text, cls) {
    el.banner.textContent = text || '';
    el.banner.className = 'banner' + (cls ? ' ' + cls : '');
  }

  function renderChips() {
    const disabled = state !== 'betting';
    el.chipRail.querySelectorAll('.chip').forEach(btn => btn.disabled = disabled);
  }

  function makeBtn(label, id, cls) {
    const b = document.createElement('button');
    b.className = 'btn ' + cls;
    b.textContent = label;
    b.id = id;
    return b;
  }

  function renderActions() {
    el.actions.innerHTML = '';

    if (state === 'betting') {
      const btn = makeBtn('Deal', 'dealBtn', 'primary');
      btn.disabled = bet <= 0;
      btn.onclick = startRound;
      el.actions.appendChild(btn);
      el.hint.textContent = bet > 0 ? 'Ready — tap Deal' : 'Tap chips to set your bet';

    } else if (state === 'player') {
      const hit   = makeBtn('Hit',   'hitBtn',    'ghost');
      const stand = makeBtn('Stand', 'standBtn',  'primary');
      hit.onclick   = onHit;
      stand.onclick = onStand;
      el.actions.appendChild(hit);
      el.actions.appendChild(stand);

      if (playerHand.length === 2 && balance >= bet) {
        const dbl = makeBtn('Double', 'doubleBtn', 'ghost');
        dbl.onclick = onDouble;
        el.actions.appendChild(dbl);
      }
      el.hint.textContent = 'Your move';

    } else if (state === 'result') {
      const again = makeBtn('New Hand', 'againBtn', 'primary');
      again.onclick = resetRound;
      el.actions.appendChild(again);
      el.hint.textContent = 'Set a new bet for the next hand';
    }
  }

  function renderAll(revealDealer) {
    renderBalance();
    renderHands(revealDealer);
    renderChips();
    renderActions();
  }

  // ── Chip rail ────────────────────────────────────────────────
  el.chipRail.addEventListener('click', (e) => {
    const btn = e.target.closest('.chip');
    if (!btn || btn.disabled) return;
    haptic('select');

    const v = btn.dataset.v;
    if (v === 'clear') {
      bet = 0;
    } else {
      const amt = parseInt(v, 10);
      if (bet + amt <= balance) bet += amt;
    }
    renderBalance();
    renderActions();
  });

  // ── Game actions ─────────────────────────────────────────────
  function startRound() {
    if (bet <= 0 || bet > balance) return;
    haptic('medium');

    balance     -= bet;
    playerHand   = [draw(), draw()];
    dealerHand   = [draw(), draw()];
    state        = 'player';

    setBanner('');
    renderAll(false);

    // Instant resolution on blackjack
    if (isBlackjack(playerHand) || isBlackjack(dealerHand)) {
      finishRound();
    }
  }

  function onHit() {
    haptic('light');
    playerHand.push(draw());

    if (handValue(playerHand) > 21) {
      renderAll(false);
      finishRound();
    } else {
      renderAll(false);
    }
  }

  function onStand() {
    haptic('light');
    dealerPlay();
  }

  function onDouble() {
    if (balance < bet) return;
    haptic('medium');
    balance -= bet;
    bet     *= 2;
    playerHand.push(draw());
    renderAll(false);

    if (handValue(playerHand) > 21) {
      finishRound();
    } else {
      dealerPlay();
    }
  }

  function dealerPlay() {
    state = 'dealer';
    renderActions();

    if (handValue(playerHand) <= 21) {
      while (handValue(dealerHand) < 17) {
        dealerHand.push(draw());
      }
    }
    renderAll(true);
    finishRound();
  }

  function finishRound() {
    state = 'result';

    const pv  = handValue(playerHand);
    const dv  = handValue(dealerHand);
    const pBJ = isBlackjack(playerHand);
    const dBJ = isBlackjack(dealerHand);

    let payout = 0, msg = '', cls = '';

    if      (pv > 21)      { msg = 'Bust — dealer wins';       cls = 'lose'; payout = 0;                         haptic('error');   }
    else if (pBJ && dBJ)   { msg = 'Both blackjack — push';    cls = 'push'; payout = bet;                       haptic('warning'); }
    else if (pBJ)          { msg = 'Blackjack! You win';        cls = 'win';  payout = Math.floor(bet * 2.5);    haptic('success'); }
    else if (dBJ)          { msg = 'Dealer blackjack';          cls = 'lose'; payout = 0;                         haptic('error');   }
    else if (dv > 21)      { msg = 'Dealer busts — you win';   cls = 'win';  payout = bet * 2;                  haptic('success'); }
    else if (pv > dv)      { msg = 'You win';                  cls = 'win';  payout = bet * 2;                  haptic('success'); }
    else if (pv < dv)      { msg = 'Dealer wins';              cls = 'lose'; payout = 0;                         haptic('error');   }
    else                   { msg = 'Push';                      cls = 'push'; payout = bet;                       haptic('warning'); }

    balance += payout;
    setBanner(msg, cls);
    renderAll(true);
    saveBalance(cls === 'win');
  }

  function resetRound() {
    playerHand = [];
    dealerHand = [];
    bet        = Math.min(bet, balance);
    state      = 'betting';
    setBanner('');
    renderAll(false);

    if (balance <= 0) {
      setBanner("You're out of chips — reloading 1000", 'push');
      balance = 1000;
      saveBalance(false);
      renderBalance();
    }
  }

  // ── Boot ─────────────────────────────────────────────────────
  freshShoe();
  loadBalance(() => renderAll(false));

})();
