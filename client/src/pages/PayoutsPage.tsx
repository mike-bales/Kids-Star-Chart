import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { fireStarConfetti } from '../lib/confetti';
import { playCelebration, playClick } from '../lib/sounds';
import { ArrowLeft, Coins, Minus, Plus, Star, Undo2 } from 'lucide-react';

interface ChildWithStars {
  id: number;
  name: string;
  color: string;
}

interface MoneyTransaction {
  id: number;
  amount: number;
  kind: 'cashout' | 'deposit' | 'spend';
  stars_spent: number;
  note: string | null;
  created_at: string;
}

interface MoneyLedger {
  lifetime_stars: number;
  stars_cashed_out: number;
  available_stars: number;
  threshold_stars: number;
  threshold_amount: number;
  ready_to_cash_out: number;
  cash_out_value: number;
  money_balance: number;
  transactions: MoneyTransaction[];
}

type FormMode = 'deposit' | 'spend' | null;

export function PayoutsPage() {
  const { isAuthenticated } = useAuth();
  const queryClient = useQueryClient();
  const [selectedChild, setSelectedChild] = useState<number | null>(null);
  const [formMode, setFormMode] = useState<FormMode>(null);
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const { data: children } = useQuery({
    queryKey: ['children'],
    queryFn: () => api<ChildWithStars[]>('/children'),
  });

  const { data: ledger } = useQuery({
    queryKey: ['money', selectedChild],
    queryFn: () => api<MoneyLedger>(`/children/${selectedChild}/money`),
    enabled: !!selectedChild,
  });

  if (!isAuthenticated) return null;

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['money', selectedChild] });
    queryClient.invalidateQueries({ queryKey: ['stars-summary', selectedChild] });
    queryClient.invalidateQueries({ queryKey: ['children'] });
  };

  const handleCashOut = async () => {
    if (!selectedChild || !ledger || ledger.ready_to_cash_out < 1 || busy) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/children/${selectedChild}/money/cashout`, { method: 'POST' });
      playCelebration();
      fireStarConfetti();
      refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not cash out');
    } finally {
      setBusy(false);
    }
  };

  const handleEntry = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedChild || !formMode || busy) return;

    const value = parseFloat(amount);
    if (isNaN(value) || value <= 0) {
      setError('Enter an amount greater than zero');
      return;
    }

    setBusy(true);
    setError(null);
    try {
      await api(`/children/${selectedChild}/money`, {
        method: 'POST',
        body: JSON.stringify({ kind: formMode, amount: value, note: note || undefined }),
      });
      playClick();
      setAmount('');
      setNote('');
      setFormMode(null);
      refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save');
    } finally {
      setBusy(false);
    }
  };

  const handleUndo = async (id: number) => {
    if (!selectedChild || busy) return;
    setBusy(true);
    try {
      await api(`/children/${selectedChild}/money/${id}/undo`, { method: 'POST' });
      refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not undo');
    } finally {
      setBusy(false);
    }
  };

  const openForm = (mode: FormMode) => {
    setFormMode(mode);
    setAmount('');
    setNote('');
    setError(null);
  };

  const formatDate = (dateStr: string) => {
    const date = new Date(dateStr + 'Z');
    return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  };

  // Stars still building toward the next uncashed reward.
  const towardNext = ledger
    ? ledger.available_stars - ledger.ready_to_cash_out * ledger.threshold_stars
    : 0;
  const progressPct = ledger?.threshold_stars
    ? Math.min(100, (towardNext / ledger.threshold_stars) * 100)
    : 0;

  return (
    <div className="max-w-lg mx-auto">
      <div className="flex items-center gap-3 mb-6">
        <Link to="/admin" className="text-indigo-400 hover:text-white p-2 -ml-2">
          <ArrowLeft size={24} />
        </Link>
        <h2 className="text-xl font-bold text-white">Money</h2>
      </div>

      {/* Child selector */}
      <div className="flex gap-2 mb-6 overflow-x-auto pb-2">
        {children?.map(c => (
          <button
            key={c.id}
            onClick={() => { setSelectedChild(c.id); setFormMode(null); setError(null); }}
            className={`flex items-center gap-2 px-4 py-2 rounded-full whitespace-nowrap transition-colors ${
              selectedChild === c.id
                ? 'bg-yellow-500 text-indigo-950 font-bold'
                : 'bg-indigo-800 text-indigo-300'
            }`}
          >
            <span
              className="w-6 h-6 rounded-full flex items-center justify-center text-xs font-bold text-white"
              style={{ backgroundColor: c.color }}
            >
              {c.name.charAt(0)}
            </span>
            {c.name}
          </button>
        ))}
      </div>

      {selectedChild && ledger && (
        <>
          {/* Money bank — the headline number */}
          <div className="bg-gradient-to-br from-green-600/30 to-emerald-800/30 border border-green-500/30 rounded-xl p-6 mb-4 text-center">
            <div className="text-green-300 text-sm uppercase tracking-wide mb-1">Money Bank</div>
            <div className="text-5xl font-bold text-green-400">
              ${ledger.money_balance.toFixed(2)}
            </div>
          </div>

          {/* Stars: lifetime never decreases, available is what's spendable */}
          <div className="grid grid-cols-2 gap-3 mb-4">
            <div className="bg-indigo-900/50 rounded-xl p-4 text-center">
              <div className="text-indigo-400 text-xs uppercase tracking-wide mb-1">
                Stars Earned Ever
              </div>
              <div className="text-2xl font-bold text-yellow-400 flex items-center justify-center gap-1">
                {ledger.lifetime_stars}
                <Star size={18} className="fill-yellow-400" />
              </div>
            </div>
            <div className="bg-indigo-900/50 rounded-xl p-4 text-center">
              <div className="text-indigo-400 text-xs uppercase tracking-wide mb-1">
                Not Cashed Yet
              </div>
              <div className="text-2xl font-bold text-white flex items-center justify-center gap-1">
                {ledger.available_stars}
                <Star size={18} className="fill-white" />
              </div>
            </div>
          </div>

          {/* One-tap cash out */}
          {ledger.ready_to_cash_out > 0 ? (
            <button
              onClick={handleCashOut}
              disabled={busy}
              className="w-full flex items-center justify-center gap-2 bg-yellow-500 hover:bg-yellow-400 disabled:opacity-50 text-indigo-950 font-bold py-5 rounded-xl mb-4 text-lg transition-colors"
            >
              <Coins size={22} />
              Cash out {ledger.ready_to_cash_out * ledger.threshold_stars} stars → $
              {ledger.cash_out_value.toFixed(2)}
            </button>
          ) : (
            <div className="bg-indigo-900/50 rounded-xl p-4 mb-4">
              <div className="flex justify-between text-sm mb-2">
                <span className="text-indigo-300">Toward next reward</span>
                <span className="text-indigo-400">
                  {towardNext} / {ledger.threshold_stars} stars
                </span>
              </div>
              <div className="h-2 bg-indigo-950 rounded-full overflow-hidden">
                <div
                  className="h-full bg-yellow-500 rounded-full transition-all"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
            </div>
          )}

          {/* Add / spend money */}
          {!formMode ? (
            <div className="grid grid-cols-2 gap-3 mb-6">
              <button
                onClick={() => openForm('deposit')}
                className="flex items-center justify-center gap-2 bg-green-600 hover:bg-green-500 text-white font-bold py-4 rounded-xl transition-colors"
              >
                <Plus size={20} />
                Add Money
              </button>
              <button
                onClick={() => openForm('spend')}
                className="flex items-center justify-center gap-2 bg-indigo-700 hover:bg-indigo-600 text-white font-bold py-4 rounded-xl transition-colors"
              >
                <Minus size={20} />
                Spent
              </button>
            </div>
          ) : (
            <form onSubmit={handleEntry} className="bg-indigo-900/50 rounded-xl p-5 mb-6 space-y-4">
              <h3 className="font-bold text-white">
                {formMode === 'deposit' ? 'Add Money' : 'Record Spending'}
              </h3>
              <div>
                <label className="block text-sm text-indigo-300 mb-1">Amount ($)</label>
                <input
                  type="number"
                  min="0.01"
                  step="0.01"
                  value={amount}
                  onChange={e => setAmount(e.target.value)}
                  placeholder="10.00"
                  className="w-full bg-indigo-800 text-white rounded-lg px-4 py-3 focus:outline-none focus:ring-2 focus:ring-green-400 text-lg"
                  autoFocus
                />
              </div>
              <div>
                <label className="block text-sm text-indigo-300 mb-1">What for?</label>
                <input
                  type="text"
                  value={note}
                  onChange={e => setNote(e.target.value)}
                  placeholder={
                    formMode === 'deposit'
                      ? 'e.g., Birthday money from Grandma'
                      : 'e.g., Pokemon cards'
                  }
                  className="w-full bg-indigo-800 text-white rounded-lg px-4 py-3 focus:outline-none focus:ring-2 focus:ring-green-400"
                />
              </div>
              <div className="flex gap-3">
                <button
                  type="button"
                  onClick={() => { setFormMode(null); setError(null); }}
                  className="flex-1 py-3 rounded-xl bg-indigo-800 text-indigo-300 font-medium hover:bg-indigo-700 transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="flex-1 bg-green-600 hover:bg-green-500 disabled:opacity-50 text-white font-bold py-3 rounded-xl transition-colors"
                >
                  Save
                </button>
              </div>
            </form>
          )}

          {error && (
            <p className="text-red-400 text-sm text-center mb-4">{error}</p>
          )}

          {/* Ledger */}
          {ledger.transactions.length > 0 ? (
            <div>
              <h3 className="text-sm font-medium text-indigo-400 uppercase tracking-wide mb-3">
                History
              </h3>
              <div className="space-y-2">
                {ledger.transactions.map(t => (
                  <div
                    key={t.id}
                    className="flex items-center justify-between gap-3 p-4 rounded-xl bg-indigo-900/50"
                  >
                    <div className="min-w-0">
                      <div
                        className={`font-bold ${t.amount >= 0 ? 'text-green-400' : 'text-orange-300'}`}
                      >
                        {t.amount >= 0 ? '+' : '−'}${Math.abs(t.amount).toFixed(2)}
                      </div>
                      {t.note && <div className="text-indigo-200 text-sm truncate">{t.note}</div>}
                      <div className="text-indigo-400 text-xs">{formatDate(t.created_at)}</div>
                    </div>
                    <button
                      onClick={() => handleUndo(t.id)}
                      disabled={busy}
                      title="Undo"
                      className="text-indigo-400 hover:text-white p-2 shrink-0 disabled:opacity-40"
                    >
                      <Undo2 size={18} />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <p className="text-indigo-400 text-center py-6 text-sm">No money activity yet</p>
          )}
        </>
      )}

      {!selectedChild && (
        <p className="text-indigo-400 text-center py-8">Select a child to view their money</p>
      )}
    </div>
  );
}
