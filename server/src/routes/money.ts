import { Router } from 'express';
import db from '../db/database';
import { requirePin } from '../middleware/requirePin';
import { z } from 'zod';

const router = Router();

// Deposits and spends are entered as a positive amount plus a direction, so the
// client never has to reason about sign.
const entrySchema = z.object({
  kind: z.enum(['deposit', 'spend']),
  amount: z.number().positive().max(10000),
  note: z.string().max(200).optional(),
});

interface Balances {
  lifetime_stars: number;
  stars_cashed_out: number;
  available_stars: number;
  threshold_stars: number;
  threshold_amount: number;
  ready_to_cash_out: number;
  cash_out_value: number;
  money_balance: number;
}

// Single source of truth for every derived total. Stars are never denormalized:
// lifetime stars come from star_logs, cashed-out stars come from money_transactions
// plus the legacy payouts table, and money is the sum of the ledger.
export function getBalances(childId: number | string): Balances {
  const lifetime = db.prepare(`
    SELECT COALESCE(SUM(stars), 0) AS total
    FROM star_logs WHERE child_id = ? AND undone_at IS NULL
  `).get(childId) as { total: number };

  const cashedOut = db.prepare(`
    SELECT COALESCE(SUM(stars_spent), 0) AS total
    FROM money_transactions
    WHERE child_id = ? AND kind = 'cashout' AND undone_at IS NULL
  `).get(childId) as { total: number };

  // Pre-existing payouts still count against the star balance so that adding the
  // money ledger does not silently hand every child their old stars back.
  const legacy = db.prepare(`
    SELECT COALESCE(SUM(stars_spent), 0) AS total FROM payouts WHERE child_id = ?
  `).get(childId) as { total: number };

  const money = db.prepare(`
    SELECT COALESCE(SUM(amount), 0) AS total
    FROM money_transactions WHERE child_id = ? AND undone_at IS NULL
  `).get(childId) as { total: number };

  const thresholdStars = parseInt(
    (db.prepare("SELECT value FROM settings WHERE key = 'reward_threshold_stars'")
      .get() as { value: string }).value
  );
  const thresholdAmount = parseFloat(
    (db.prepare("SELECT value FROM settings WHERE key = 'reward_threshold_amount'")
      .get() as { value: string }).value
  );

  const starsCashedOut = cashedOut.total + legacy.total;
  const available = lifetime.total - starsCashedOut;
  const ready = thresholdStars > 0 ? Math.floor(available / thresholdStars) : 0;

  return {
    lifetime_stars: lifetime.total,
    stars_cashed_out: starsCashedOut,
    available_stars: available,
    threshold_stars: thresholdStars,
    threshold_amount: thresholdAmount,
    ready_to_cash_out: ready,
    cash_out_value: +(ready * thresholdAmount).toFixed(2),
    money_balance: +money.total.toFixed(2),
  };
}

function requireChild(childId: string): boolean {
  return !!db.prepare(
    'SELECT id FROM children WHERE id = ? AND deleted_at IS NULL'
  ).get(childId);
}

// Balance summary — public, so the kids' screens can show it.
router.get('/:childId/money/summary', (req, res) => {
  if (!requireChild(String(req.params.childId))) {
    res.status(404).json({ error: 'Child not found' });
    return;
  }
  res.json(getBalances(String(req.params.childId)));
});

// Ledger history — public, so kids can see what they've saved and spent.
router.get('/:childId/money', (req, res) => {
  if (!requireChild(String(req.params.childId))) {
    res.status(404).json({ error: 'Child not found' });
    return;
  }
  const transactions = db.prepare(`
    SELECT * FROM money_transactions
    WHERE child_id = ? AND undone_at IS NULL
    ORDER BY created_at DESC, id DESC
  `).all(String(req.params.childId));

  res.json({ ...getBalances(String(req.params.childId)), transactions });
});

// One-tap cash-out: converts every full reward the child has earned into money.
// The server computes the amount so the client can never disagree with it.
router.post('/:childId/money/cashout', requirePin, (req, res) => {
  const childId = String(req.params.childId);
  if (!requireChild(childId)) {
    res.status(404).json({ error: 'Child not found' });
    return;
  }

  const before = getBalances(childId);
  if (before.ready_to_cash_out < 1) {
    res.status(400).json({
      error: `Not enough stars yet — ${before.available_stars} of ${before.threshold_stars} toward the next reward.`,
    });
    return;
  }

  const starsSpent = before.ready_to_cash_out * before.threshold_stars;
  const amount = before.cash_out_value;
  const note = `Cashed out ${starsSpent} stars`;

  const info = db.prepare(`
    INSERT INTO money_transactions (child_id, amount, kind, stars_spent, note)
    VALUES (?, ?, 'cashout', ?, ?)
  `).run(childId, amount, starsSpent, note);

  res.status(201).json({
    transaction: db.prepare('SELECT * FROM money_transactions WHERE id = ?')
      .get(info.lastInsertRowid),
    ...getBalances(childId),
  });
});

// Add or spend money directly — birthday cash in, a purchase out.
router.post('/:childId/money', requirePin, (req, res) => {
  const childId = String(req.params.childId);
  const result = entrySchema.safeParse(req.body);
  if (!result.success) {
    res.status(400).json({ error: result.error.flatten() });
    return;
  }
  if (!requireChild(childId)) {
    res.status(404).json({ error: 'Child not found' });
    return;
  }

  const { kind, amount, note } = result.data;
  const signed = kind === 'spend' ? -amount : amount;

  const info = db.prepare(`
    INSERT INTO money_transactions (child_id, amount, kind, stars_spent, note)
    VALUES (?, ?, ?, 0, ?)
  `).run(childId, signed, kind, note || null);

  res.status(201).json({
    transaction: db.prepare('SELECT * FROM money_transactions WHERE id = ?')
      .get(info.lastInsertRowid),
    ...getBalances(childId),
  });
});

// Undo — soft delete, mirroring how star_logs handles it. Undoing a cash-out
// returns the stars as well as removing the money, since both live on one row.
router.post('/:childId/money/:id/undo', requirePin, (req, res) => {
  const existing = db.prepare(`
    SELECT * FROM money_transactions WHERE id = ? AND child_id = ? AND undone_at IS NULL
  `).get(String(req.params.id), String(req.params.childId));

  if (!existing) {
    res.status(404).json({ error: 'Transaction not found' });
    return;
  }

  db.prepare("UPDATE money_transactions SET undone_at = datetime('now') WHERE id = ?")
    .run(String(req.params.id));

  res.json(getBalances(String(req.params.childId)));
});

export default router;
