(() => {
  const STORAGE_KEY = 'unbury_loan_app_v1';
  const MAX_MONTHS = 600; // 50-year cap to avoid infinite loops
  const COLORS = [
    '#1d4e3e', // deep forest
    '#385a7c', // slate blue
    '#b4652f', // terracotta / ochre
    '#7c3f4c', // muted burgundy
    '#5e6e58', // sage
    '#4f4668', // dusty plum
    '#8c734b', // brass
    '#475569', // charcoal slate
  ];

  const DEFAULT_LOANS = [
    { id: 'loan-1', name: 'Credit Card', balance: 7200, minPayment: 170, apr: 22.99 },
    { id: 'loan-2', name: 'Personal Loan', balance: 2800, minPayment: 95, apr: 5.5 },
    { id: 'loan-3', name: 'Auto Loan', balance: 14500, minPayment: 295, apr: 6.25 },
  ];

  const DEFAULT_STATE = {
    loans: DEFAULT_LOANS.map((l) => ({ ...l })),
    monthlyPayment: 850,
    strategy: 'avalanche', // 'avalanche' | 'snowball'
    chartMode: 'principal', // 'principal' | 'interest'
    scheduleMode: 'yearly', // 'yearly' | 'monthly'
  };

  let state = loadState();
  let lastSimulation = null;

  // Formatters
  const fmtCurrency = (n, decimals = 0) => {
    const val = Number.isFinite(n) ? n : 0;
    return val.toLocaleString('en-US', {
      style: 'currency',
      currency: 'USD',
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    });
  };

  const fmtCompact = (n) => {
    if (n >= 1000000) return `$${(n / 1000000).toFixed(1)}M`;
    if (n >= 1000) return `$${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k`;
    return `$${Math.round(n)}`;
  };

  const addMonths = (date, months) => {
    const d = new Date(date.getFullYear(), date.getMonth() + months, 1);
    return d;
  };

  const fmtMonthYear = (date) =>
    date.toLocaleDateString('en-US', { month: 'short', year: 'numeric' });

  const fmtDuration = (months) => {
    if (months <= 0) return '0 mo';
    const y = Math.floor(months / 12);
    const m = months % 12;
    if (y === 0) return `${m} mo`;
    if (m === 0) return `${y} yr`;
    return `${y} yr ${m} mo`;
  };

  const loanColor = (index) => COLORS[index % COLORS.length];

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return structuredClone(DEFAULT_STATE);
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed.loans)) return structuredClone(DEFAULT_STATE);
      return {
        loans: parsed.loans.map((l, i) => ({
          id: sanitizeId(l.id) || `loan-${Date.now()}-${i}`,
          name: typeof l.name === 'string' ? l.name : `Loan ${i + 1}`,
          balance: Math.max(0, Number(l.balance) || 0),
          minPayment: Math.max(0, Number(l.minPayment) || 0),
          apr: Math.max(0, Math.min(100, Number(l.apr) || 0)),
        })),
        monthlyPayment: Math.max(0, Number(parsed.monthlyPayment) || 0),
        strategy: parsed.strategy === 'snowball' ? 'snowball' : 'avalanche',
        chartMode: parsed.chartMode === 'interest' ? 'interest' : 'principal',
        scheduleMode: parsed.scheduleMode === 'monthly' ? 'monthly' : 'yearly',
      };
    } catch {
      return structuredClone(DEFAULT_STATE);
    }
  }

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // Ignore storage quota errors
    }
  }

  /**
   * Simulates loan payoff with monthly compounding.
   * mode: 'avalanche' | 'snowball' | 'minimums'
   */
  function simulate(loansInput, monthlyBudget, mode) {
    const startDate = new Date();
    const loans = loansInput
      .map((l, idx) => ({
        id: l.id,
        name: l.name.trim() || `Loan ${idx + 1}`,
        initialBalance: Math.max(0, Number(l.balance) || 0),
        balance: Math.max(0, Number(l.balance) || 0),
        minPayment: Math.max(0, Number(l.minPayment) || 0),
        apr: Math.max(0, Number(l.apr) || 0),
        monthlyRate: Math.max(0, Number(l.apr) || 0) / 100 / 12,
        interestPaid: 0,
        payoffMonth: null,
        color: loanColor(idx),
      }))
      .filter((l) => l.initialBalance > 0.005);

    const totalPrincipal = loans.reduce((s, l) => s + l.initialBalance, 0);
    const totalMinPayment = loans.reduce((s, l) => s + l.minPayment, 0);

    if (loans.length === 0) {
      return {
        loans: [],
        months: 0,
        neverPaysOff: false,
        totalPrincipal: 0,
        totalInterest: 0,
        totalPaid: 0,
        totalMinPayment: 0,
        startDate,
        history: [],
      };
    }

    const history = [
      {
        month: 0,
        date: addMonths(startDate, 0),
        payment: 0,
        principalPaid: 0,
        interestPaid: 0,
        cumulativeInterest: 0,
        totalBalance: totalPrincipal,
        balances: loans.map((l) => l.balance),
        loanInterest: loans.map(() => 0),
        paidOffIds: [],
      },
    ];

    let cumulativeInterest = 0;
    let month = 0;
    let neverPaysOff = false;

    const sorter = (a, b) => {
      if (mode === 'snowball') {
        if (Math.abs(a.balance - b.balance) > 0.005) return a.balance - b.balance;
        return b.apr - a.apr;
      }
      // avalanche (default)
      if (Math.abs(b.apr - a.apr) > 0.0001) return b.apr - a.apr;
      return a.balance - b.balance;
    };

    while (month < MAX_MONTHS) {
      const active = loans.filter((l) => l.balance > 0.005);
      if (active.length === 0) break;

      month += 1;
      let monthInterest = 0;
      let monthPayment = 0;
      const paidOffIds = [];

      // 1. Accrue monthly interest on each active loan
      for (const loan of active) {
        const interest = loan.balance * loan.monthlyRate;
        loan.balance += interest;
        loan.interestPaid += interest;
        monthInterest += interest;
      }
      cumulativeInterest += monthInterest;

      if (mode === 'minimums') {
        // Pay only each active loan's own minimum (no rollover)
        for (const loan of active) {
          const pay = Math.min(loan.balance, loan.minPayment);
          loan.balance -= pay;
          monthPayment += pay;
          if (loan.balance <= 0.005) {
            loan.balance = 0;
            if (loan.payoffMonth === null) {
              loan.payoffMonth = month;
              paidOffIds.push(loan.id);
            }
          }
        }
      } else {
        // Fixed total budget with rollover of freed minimums
        let budget = Math.max(0, monthlyBudget);

        // First pay minimums (if budget is less than total active mins, allocate proportionally)
        const activeMinSum = active.reduce((s, l) => s + Math.min(l.balance, l.minPayment), 0);
        if (budget >= activeMinSum) {
          for (const loan of active) {
            const minDue = Math.min(loan.balance, loan.minPayment);
            loan.balance -= minDue;
            budget -= minDue;
            monthPayment += minDue;
            if (loan.balance <= 0.005) {
              loan.balance = 0;
              if (loan.payoffMonth === null) {
                loan.payoffMonth = month;
                paidOffIds.push(loan.id);
              }
            }
          }

          // Apply remaining extra budget in strategy order (avalanche or snowball)
          const stillActive = loans.filter((l) => l.balance > 0.005).sort(sorter);
          for (const loan of stillActive) {
            if (budget <= 0.005) break;
            const extra = Math.min(loan.balance, budget);
            loan.balance -= extra;
            budget -= extra;
            monthPayment += extra;
            if (loan.balance <= 0.005) {
              loan.balance = 0;
              if (loan.payoffMonth === null) {
                loan.payoffMonth = month;
                paidOffIds.push(loan.id);
              }
            }
          }
        } else {
          // Under-paying minimums: allocate budget proportionally so user sees the impact
          const ratio = activeMinSum > 0 ? budget / activeMinSum : 0;
          for (const loan of active) {
            const minDue = Math.min(loan.balance, loan.minPayment);
            const pay = Math.min(loan.balance, minDue * ratio);
            loan.balance -= pay;
            monthPayment += pay;
            if (loan.balance <= 0.005) {
              loan.balance = 0;
              if (loan.payoffMonth === null) {
                loan.payoffMonth = month;
                paidOffIds.push(loan.id);
              }
            }
          }
        }
      }

      const totalBalance = loans.reduce((s, l) => s + l.balance, 0);
      const principalPaid = monthPayment - monthInterest;

      history.push({
        month,
        date: addMonths(startDate, month),
        payment: monthPayment,
        principalPaid,
        interestPaid: monthInterest,
        cumulativeInterest,
        totalBalance,
        balances: loans.map((l) => l.balance),
        loanInterest: loans.map((l) => l.interestPaid),
        paidOffIds,
      });

      if (totalBalance <= 0.005) break;
    }

    if (loans.some((l) => l.balance > 0.005)) {
      neverPaysOff = true;
    }

    return {
      loans,
      months: month,
      neverPaysOff,
      totalPrincipal,
      totalInterest: cumulativeInterest,
      totalPaid: totalPrincipal + cumulativeInterest,
      totalMinPayment,
      startDate,
      history,
    };
  }

  // DOM refs
  const els = {
    monthlyInput: document.getElementById('monthly-payment-input'),
    monthlySlider: document.getElementById('monthly-payment-slider'),
    sliderMinLabel: document.getElementById('slider-min-label'),
    sliderMaxLabel: document.getElementById('slider-max-label'),
    extraLabel: document.getElementById('extra-payment-label'),
    minReqBadge: document.getElementById('min-req-badge'),
    paymentWarning: document.getElementById('payment-warning'),
    simulationWarning: document.getElementById('simulation-warning'),
    loansList: document.getElementById('loans-list'),
    loanCount: document.getElementById('loan-count'),
    emptyLoans: document.getElementById('empty-loans'),
    btnAddLoan: document.getElementById('btn-add-loan'),
    btnPrint: document.getElementById('btn-print'),
    btnExportCsv: document.getElementById('btn-export-csv'),
    btnResetDemo: document.getElementById('btn-reset-demo'),
    btnClearAll: document.getElementById('btn-clear-all'),
    confirmDialog: document.getElementById('confirm-dialog'),
    confirmTitle: document.getElementById('confirm-title'),
    confirmMessage: document.getElementById('confirm-message'),
    confirmCancel: document.getElementById('confirm-cancel'),
    confirmOk: document.getElementById('confirm-ok'),
    kpiPayoffDate: document.getElementById('kpi-payoff-date'),
    kpiPayoffDuration: document.getElementById('kpi-payoff-duration'),
    kpiTotalInterest: document.getElementById('kpi-total-interest'),
    kpiInterestSaved: document.getElementById('kpi-interest-saved'),
    kpiTotalPrincipal: document.getElementById('kpi-total-principal'),
    kpiTotalPaid: document.getElementById('kpi-total-paid'),
    kpiMonthsSaved: document.getElementById('kpi-months-saved'),
    kpiMinDate: document.getElementById('kpi-min-date'),
    mainChartTitle: document.getElementById('main-chart-title'),
    mainChartSubtitle: document.getElementById('main-chart-subtitle'),
    mainChartContainer: document.getElementById('main-chart-container'),
    mainChartLegend: document.getElementById('main-chart-legend'),
    donutContainer: document.getElementById('donut-chart-container'),
    comparisonContainer: document.getElementById('comparison-container'),
    timelineContainer: document.getElementById('timeline-container'),
    scheduleTbody: document.getElementById('schedule-tbody'),
    tooltip: document.getElementById('chart-tooltip'),
  };

  // Render loans list (only rebuild when loan count/ids change, not while typing inside input)
  function renderLoansList() {
    els.loanCount.textContent = state.loans.length;
    els.emptyLoans.classList.toggle('hidden', state.loans.length > 0);
    els.loansList.innerHTML = '';

    state.loans.forEach((loan, idx) => {
      const card = document.createElement('div');
      card.className = 'loan-item';
      card.dataset.id = loan.id;
      const color = loanColor(idx);

      const safeId = escapeAttr(loan.id);
      card.innerHTML = `
        <div class="loan-item-header">
          <span class="loan-color-dot" style="background:${color}"></span>
          <input
            type="text"
            class="loan-name-input"
            value="${escapeAttr(loan.name)}"
            placeholder="Loan name"
            data-field="name"
            aria-label="Loan name"
          />
          <button type="button" class="icon-btn" data-action="remove" title="Remove loan" aria-label="Remove ${escapeAttr(loan.name)}">&times;</button>
        </div>
        <div class="loan-fields">
          <div class="field">
            <label for="${safeId}-balance">Balance</label>
            <div class="currency-input">
              <span class="prefix">$</span>
              <input id="${safeId}-balance" type="number" min="0" step="100" value="${loan.balance}" data-field="balance" inputmode="decimal" />
            </div>
          </div>
          <div class="field">
            <label for="${safeId}-min">Min payment</label>
            <div class="currency-input">
              <span class="prefix">$</span>
              <input id="${safeId}-min" type="number" min="0" step="10" value="${loan.minPayment}" data-field="minPayment" inputmode="decimal" />
            </div>
          </div>
          <div class="field">
            <label for="${safeId}-apr">APR</label>
            <div class="currency-input has-suffix">
              <input id="${safeId}-apr" type="number" min="0" max="100" step="0.01" value="${loan.apr}" data-field="apr" inputmode="decimal" />
              <span class="suffix">%</span>
            </div>
          </div>
        </div>
      `;

      els.loansList.appendChild(card);
    });
  }

  function sanitizeId(id) {
    if (typeof id !== 'string') return '';
    return id.replace(/[^a-zA-Z0-9_-]/g, '');
  }

  function escapeAttr(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/"/g, '&quot;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  function updatePaymentControls(totalMin) {
    const roundedMin = Math.ceil(totalMin);
    const sliderMax = Math.max(2500, Math.ceil(Math.max(roundedMin * 3.5, state.monthlyPayment * 1.4) / 100) * 100);

    els.minReqBadge.textContent = `Min: ${fmtCurrency(roundedMin)}`;
    els.monthlySlider.min = 0;
    els.monthlySlider.max = sliderMax;
    els.monthlySlider.value = Math.min(sliderMax, state.monthlyPayment);
    els.sliderMinLabel.textContent = '$0';
    els.sliderMaxLabel.textContent = fmtCompact(sliderMax);

    if (document.activeElement !== els.monthlyInput) {
      els.monthlyInput.value = state.monthlyPayment;
    }

    const extra = state.monthlyPayment - totalMin;
    if (totalMin === 0) {
      els.extraLabel.textContent = '+$0 extra/mo';
      els.extraLabel.classList.remove('is-short');
      els.paymentWarning.classList.add('hidden');
    } else if (extra >= -0.01) {
      els.extraLabel.textContent = `+${fmtCurrency(Math.max(0, extra))} extra/mo`;
      els.extraLabel.classList.remove('is-short');
      els.paymentWarning.classList.add('hidden');
    } else {
      els.extraLabel.textContent = `${fmtCurrency(Math.abs(extra))} below min`;
      els.extraLabel.classList.add('is-short');
      els.paymentWarning.textContent = `Your total payment is below the combined minimum of ${fmtCurrency(totalMin)}/mo. Increase it to avoid late fees and rising balances.`;
      els.paymentWarning.classList.remove('hidden');
    }
  }

  function updateAll() {
    saveState();

    const activeLoans = state.loans.filter((l) => (Number(l.balance) || 0) > 0.005);
    const totalMin = activeLoans.reduce((s, l) => s + (Number(l.minPayment) || 0), 0);

    updatePaymentControls(totalMin);

    const simActive = simulate(state.loans, state.monthlyPayment, state.strategy);
    const simAvalanche = simulate(state.loans, state.monthlyPayment, 'avalanche');
    const simSnowball = simulate(state.loans, state.monthlyPayment, 'snowball');
    const simMinimums = simulate(state.loans, totalMin, 'minimums');

    lastSimulation = { simActive, simAvalanche, simSnowball, simMinimums };

    // Strategy buttons state
    document.querySelectorAll('.seg-btn').forEach((btn) => {
      const active = btn.dataset.strategy === state.strategy;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });

    // Chart tabs
    document.querySelectorAll('[data-chart]').forEach((btn) => {
      const active = btn.dataset.chart === state.chartMode;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    });

    // Schedule tabs
    document.querySelectorAll('[data-schedule]').forEach((btn) => {
      const active = btn.dataset.schedule === state.scheduleMode;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    });

    // KPIs
    if (simActive.loans.length === 0) {
      els.kpiPayoffDate.textContent = '—';
      els.kpiPayoffDuration.textContent = 'Add a loan to begin';
      els.kpiTotalInterest.textContent = '$0';
      els.kpiInterestSaved.textContent = '—';
      els.kpiTotalPrincipal.textContent = '$0';
      els.kpiTotalPaid.textContent = 'Total paid: $0';
      els.kpiMonthsSaved.textContent = '0 mo';
      els.kpiMinDate.textContent = 'Min only: —';
      els.simulationWarning.classList.add('hidden');
    } else if (simActive.neverPaysOff) {
      els.kpiPayoffDate.textContent = '50+ years';
      els.kpiPayoffDuration.textContent = 'Payment too low to finish';
      els.kpiTotalInterest.textContent = fmtCurrency(simActive.totalInterest) + '+';
      els.kpiInterestSaved.textContent = 'Increase monthly payment';
      els.kpiTotalPrincipal.textContent = fmtCurrency(simActive.totalPrincipal);
      els.kpiTotalPaid.textContent = `Paid in 50 yr: ${fmtCurrency(simActive.totalPaid)}`;
      els.kpiMonthsSaved.textContent = '—';
      els.kpiMinDate.textContent = 'Min only: 50+ years';
      els.simulationWarning.textContent =
        'At this monthly payment, interest accrues faster than your balance shrinks (or exceeds 50 years). Try raising your monthly payment.';
      els.simulationWarning.classList.remove('hidden');
    } else {
      els.simulationWarning.classList.add('hidden');
      const payoffDate = addMonths(simActive.startDate, simActive.months);
      els.kpiPayoffDate.textContent = fmtMonthYear(payoffDate);
      els.kpiPayoffDuration.textContent = `${fmtDuration(simActive.months)} (${simActive.months} mo)`;

      els.kpiTotalInterest.textContent = fmtCurrency(simActive.totalInterest);
      const interestSaved = simMinimums.neverPaysOff
        ? null
        : Math.max(0, simMinimums.totalInterest - simActive.totalInterest);
      els.kpiInterestSaved.textContent =
        interestSaved === null
          ? 'Avoids runaway debt'
          : interestSaved > 0.5
            ? `Saves ${fmtCurrency(interestSaved)} vs min`
            : 'Paying minimums only';

      els.kpiTotalPrincipal.textContent = fmtCurrency(simActive.totalPrincipal);
      els.kpiTotalPaid.textContent = `Total paid: ${fmtCurrency(simActive.totalPaid)}`;

      if (simMinimums.neverPaysOff) {
        els.kpiMonthsSaved.textContent = '∞';
        els.kpiMinDate.textContent = 'Min only: 50+ years';
      } else {
        const monthsSaved = Math.max(0, simMinimums.months - simActive.months);
        els.kpiMonthsSaved.textContent = fmtDuration(monthsSaved);
        const minDate = addMonths(simMinimums.startDate, simMinimums.months);
        els.kpiMinDate.textContent = `Min only: ${fmtMonthYear(minDate)}`;
      }
    }

    renderMainChart(simActive, simMinimums);
    renderDonutChart(simActive);
    renderComparison(simAvalanche, simSnowball, simMinimums);
    renderTimeline(simActive);
    renderScheduleTable(simActive);
  }

  // Main Interactive SVG Stacked Area Chart
  function renderMainChart(sim, simMin) {
    if (state.chartMode === 'principal') {
      els.mainChartTitle.textContent = 'Remaining balance';
      els.mainChartSubtitle.textContent = 'Dashed line shows minimums only.';
    } else {
      els.mainChartTitle.textContent = 'Cumulative interest paid';
      els.mainChartSubtitle.textContent = 'Dashed line shows minimums only.';
    }

    if (!sim || sim.loans.length === 0 || sim.history.length < 2) {
      els.mainChartContainer.innerHTML =
        '<div class="empty-state" style="padding:72px 16px">Add at least one loan with a balance to see your chart.</div>';
      els.mainChartLegend.innerHTML = '';
      return;
    }

    const width = Math.max(360, els.mainChartContainer.clientWidth || 720);
    const height = 290;
    const pad = { top: 18, right: 20, bottom: 34, left: 62 };
    const plotW = width - pad.left - pad.right;
    const plotH = height - pad.top - pad.bottom;

    const history = sim.history;
    const minHistory = simMin && simMin.history ? simMin.history : [];
    const maxMonths = Math.max(1, history[history.length - 1].month);

    // For baseline comparison, clip minimums curve to same x-axis window so user sees savings gap clearly
    const baselinePoints = minHistory.filter((p) => p.month <= maxMonths);
    if (
      minHistory.length > 0 &&
      baselinePoints.length > 0 &&
      baselinePoints[baselinePoints.length - 1].month < maxMonths &&
      !simMin.neverPaysOff
    ) {
      baselinePoints.push({
        month: maxMonths,
        totalBalance: 0,
        cumulativeInterest: simMin.totalInterest,
      });
    }

    const seriesKey = state.chartMode === 'principal' ? 'balances' : 'loanInterest';
    const totalKey = state.chartMode === 'principal' ? 'totalBalance' : 'cumulativeInterest';

    let maxY = 0;
    for (const pt of history) {
      const v = state.chartMode === 'principal' ? pt.totalBalance : pt.cumulativeInterest;
      if (v > maxY) maxY = v;
    }
    for (const pt of baselinePoints) {
      const v = pt[totalKey];
      if (v > maxY) maxY = v;
    }
    maxY = niceMax(maxY * 1.06);

    const xScale = (m) => pad.left + (m / maxMonths) * plotW;
    const yScale = (v) => pad.top + plotH - (v / maxY) * plotH;

    // Gridlines (5 ticks)
    let gridSvg = '';
    const yTicks = 4;
    for (let i = 0; i <= yTicks; i++) {
      const val = (maxY / yTicks) * i;
      const y = yScale(val);
      gridSvg += `
        <line x1="${pad.left}" y1="${y}" x2="${width - pad.right}" y2="${y}" stroke="#ece9e1" stroke-width="1" />
        <text x="${pad.left - 10}" y="${y + 4}" text-anchor="end" fill="#7c776e" font-size="11">${fmtCompact(val)}</text>
      `;
    }

    // X-axis ticks (up to 6 nicely spaced)
    const xTickCount = Math.min(6, Math.max(2, maxMonths));
    for (let i = 0; i <= xTickCount; i++) {
      const m = Math.round((maxMonths / xTickCount) * i);
      const x = xScale(m);
      const label = i === 0 ? 'Now' : fmtMonthYear(addMonths(sim.startDate, m));
      gridSvg += `
        <text x="${x}" y="${height - 10}" text-anchor="${i === 0 ? 'start' : i === xTickCount ? 'end' : 'middle'}" fill="#7c776e" font-size="11">${label}</text>
      `;
    }

    // Downsample points if history is very long (>140 months) for crisp SVG performance
    const step = history.length > 140 ? Math.ceil(history.length / 140) : 1;
    const sampled = history.filter((_, i) => i % step === 0 || i === history.length - 1);

    // Build stacked area paths bottom-to-top
    let areasSvg = '';
    const numLoans = sim.loans.length;
    const prevTop = sampled.map(() => 0);

    for (let li = 0; li < numLoans; li++) {
      const loan = sim.loans[li];
      const topVals = sampled.map((pt, si) => prevTop[si] + pt[seriesKey][li]);

      let d = `M ${xScale(sampled[0].month).toFixed(1)} ${yScale(topVals[0]).toFixed(1)}`;
      for (let si = 1; si < sampled.length; si++) {
        d += ` L ${xScale(sampled[si].month).toFixed(1)} ${yScale(topVals[si]).toFixed(1)}`;
      }
      for (let si = sampled.length - 1; si >= 0; si--) {
        d += ` L ${xScale(sampled[si].month).toFixed(1)} ${yScale(prevTop[si]).toFixed(1)}`;
      }
      d += ' Z';

      areasSvg += `<path d="${d}" fill="${loan.color}" fill-opacity="0.78" stroke="#fff" stroke-width="0.6" />`;

      for (let si = 0; si < sampled.length; si++) {
        prevTop[si] = topVals[si];
      }
    }

    // Baseline dashed curve (minimums only)
    let baselineSvg = '';
    const showBaseline = baselinePoints.length > 1 && !simMin.neverPaysOff && Math.abs(state.monthlyPayment - sim.totalMinPayment) > 1;
    if (showBaseline) {
      const bStep = baselinePoints.length > 140 ? Math.ceil(baselinePoints.length / 140) : 1;
      const bSampled = baselinePoints.filter((_, i) => i % bStep === 0 || i === baselinePoints.length - 1);
      let bd = `M ${xScale(bSampled[0].month).toFixed(1)} ${yScale(bSampled[0][totalKey]).toFixed(1)}`;
      for (let i = 1; i < bSampled.length; i++) {
        bd += ` L ${xScale(bSampled[i].month).toFixed(1)} ${yScale(bSampled[i][totalKey]).toFixed(1)}`;
      }
      baselineSvg = `<path d="${bd}" fill="none" stroke="#8a8479" stroke-width="1.8" stroke-dasharray="5 4" />`;
    }

    els.mainChartContainer.innerHTML = `
      <svg viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${escapeAttr(els.mainChartTitle.textContent)}">
        ${gridSvg}
        ${areasSvg}
        ${baselineSvg}
        <line id="chart-hover-line" x1="0" y1="${pad.top}" x2="0" y2="${pad.top + plotH}" stroke="#0f172a" stroke-width="1.2" stroke-dasharray="3 3" opacity="0" pointer-events="none" />
        <rect id="chart-overlay" x="${pad.left}" y="${pad.top}" width="${plotW}" height="${plotH}" fill="transparent" style="cursor:crosshair" />
      </svg>
    `;

    // Legend
    let legendHtml = sim.loans
      .map(
        (l) => `
        <span class="legend-item">
          <span class="legend-swatch" style="background:${l.color}"></span>
          <span>${escapeHtml(l.name)}</span>
        </span>`
      )
      .join('');
    if (showBaseline) {
      legendHtml += `
        <span class="legend-item">
          <span class="legend-swatch dashed"></span>
          <span>Minimums only</span>
        </span>`;
    }
    els.mainChartLegend.innerHTML = legendHtml;

    // Interactive hover / pointer tooltip
    const overlay = els.mainChartContainer.querySelector('#chart-overlay');
    const hoverLine = els.mainChartContainer.querySelector('#chart-hover-line');
    const svgEl = els.mainChartContainer.querySelector('svg');

    const showTooltipAt = (clientX, clientY) => {
      const rect = svgEl.getBoundingClientRect();
      const relX = ((clientX - rect.left) / rect.width) * width;
      const clampedX = Math.max(pad.left, Math.min(pad.left + plotW, relX));
      const m = Math.round(((clampedX - pad.left) / plotW) * maxMonths);
      const pt = history[Math.min(history.length - 1, Math.max(0, m))];

      const xPos = xScale(pt.month);
      hoverLine.setAttribute('x1', xPos);
      hoverLine.setAttribute('x2', xPos);
      hoverLine.setAttribute('opacity', '0.75');

      const minPt = minHistory.length > pt.month ? minHistory[pt.month] : null;
      const totalVal = pt[totalKey];
      const rows = sim.loans
        .map((l, i) => {
          const val = pt[seriesKey][i];
          return `
            <div class="tooltip-row">
              <span class="tooltip-label"><span class="tooltip-dot" style="background:${l.color}"></span>${escapeHtml(l.name)}</span>
              <span class="tooltip-val">${fmtCurrency(val)}</span>
            </div>`;
        })
        .join('');

      const minRow =
        showBaseline && minPt
          ? `<div class="tooltip-row">
               <span class="tooltip-label">Min only</span>
               <span class="tooltip-val" style="color:#cbd5e1">${fmtCurrency(minPt[totalKey])}</span>
             </div>`
          : '';

      els.tooltip.innerHTML = `
        <div class="tooltip-title">${pt.month === 0 ? 'Today' : `${fmtMonthYear(pt.date)} (Mo ${pt.month})`}</div>
        ${rows}
        <div class="tooltip-row tooltip-total">
          <span>${state.chartMode === 'principal' ? 'Total balance' : 'Total interest'}</span>
          <span>${fmtCurrency(totalVal)}</span>
        </div>
        ${minRow}
      `;
      els.tooltip.classList.remove('hidden');

      const ttRect = els.tooltip.getBoundingClientRect();
      let left = clientX + 14;
      if (left + ttRect.width > window.innerWidth - 12) {
        left = clientX - ttRect.width - 14;
      }
      const top = Math.max(12, Math.min(window.innerHeight - ttRect.height - 12, clientY - 24));
      els.tooltip.style.left = `${left}px`;
      els.tooltip.style.top = `${top}px`;
    };

    const hideTooltip = () => {
      hoverLine.setAttribute('opacity', '0');
      els.tooltip.classList.add('hidden');
    };

    overlay.addEventListener('pointermove', (e) => showTooltipAt(e.clientX, e.clientY));
    overlay.addEventListener('pointerleave', hideTooltip);
    overlay.addEventListener('pointercancel', hideTooltip);
  }

  function niceMax(val) {
    if (val <= 0) return 100;
    const exp = Math.floor(Math.log10(val));
    const frac = val / 10 ** exp;
    let nice;
    if (frac <= 1) nice = 1;
    else if (frac <= 2) nice = 2;
    else if (frac <= 2.5) nice = 2.5;
    else if (frac <= 5) nice = 5;
    else nice = 10;
    return nice * 10 ** exp;
  }

  // Donut Chart: Principal vs Interest
  function renderDonutChart(sim) {
    if (!sim || sim.loans.length === 0 || sim.totalPaid <= 0) {
      els.donutContainer.innerHTML = '<div class="empty-state">No loan data yet.</div>';
      return;
    }

    const total = sim.totalPrincipal + sim.totalInterest;
    const principalPct = (sim.totalPrincipal / total) * 100;
    const interestPct = 100 - principalPct;

    const size = 156;
    const stroke = 22;
    const r = (size - stroke) / 2;
    const c = 2 * Math.PI * r;
    const principalLen = (principalPct / 100) * c;
    const interestLen = (interestPct / 100) * c;

    els.donutContainer.innerHTML = `
      <svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" aria-label="Principal vs interest donut chart">
        <circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="#ece9e1" stroke-width="${stroke}" />
        <circle
          cx="${size / 2}" cy="${size / 2}" r="${r}"
          fill="none" stroke="#1d4e3e" stroke-width="${stroke}"
          stroke-dasharray="${principalLen} ${c}"
          transform="rotate(-90 ${size / 2} ${size / 2})"
        />
        <circle
          cx="${size / 2}" cy="${size / 2}" r="${r}"
          fill="none" stroke="#b4652f" stroke-width="${stroke}"
          stroke-dasharray="${interestLen} ${c}"
          stroke-dashoffset="${-principalLen}"
          transform="rotate(-90 ${size / 2} ${size / 2})"
        />
        <text x="50%" y="47%" text-anchor="middle" fill="#7c776e" font-size="10.5" font-weight="600" letter-spacing="0.04em">TOTAL PAID</text>
        <text x="50%" y="61%" text-anchor="middle" fill="#1a1917" font-family="Georgia, serif" font-size="16" font-weight="700">${fmtCompact(total)}</text>
      </svg>
      <div class="donut-stats">
        <div class="donut-stat">
          <div class="donut-stat-head"><span class="legend-swatch" style="background:#1d4e3e"></span>Principal</div>
          <div class="donut-stat-value">${fmtCurrency(sim.totalPrincipal)}</div>
          <div class="donut-stat-pct">${principalPct.toFixed(1)}% of total</div>
        </div>
        <div class="donut-stat">
          <div class="donut-stat-head"><span class="legend-swatch" style="background:#b4652f"></span>Interest</div>
          <div class="donut-stat-value">${fmtCurrency(sim.totalInterest)}</div>
          <div class="donut-stat-pct">${interestPct.toFixed(1)}% of total</div>
        </div>
      </div>
    `;
  }

  // Strategy Comparison Bars
  function renderComparison(av, sb, min) {
    if (!av || av.loans.length === 0) {
      els.comparisonContainer.innerHTML = '<div class="empty-state">Add loans to compare strategies.</div>';
      return;
    }

    const rows = [
      { key: 'avalanche', label: 'Avalanche', sim: av, color: '#1d4e3e' },
      { key: 'snowball', label: 'Snowball', sim: sb, color: '#385a7c' },
      { key: 'minimums', label: 'Minimums only', sim: min, color: '#a8a298' },
    ];

    const maxInterest = Math.max(1, ...rows.map((r) => r.sim.totalInterest));
    const bestInterest = Math.min(av.totalInterest, sb.totalInterest);

    els.comparisonContainer.innerHTML = rows
      .map((r) => {
        const pct = Math.max(4, (r.sim.totalInterest / maxInterest) * 100);
        const isActive = state.strategy === r.key;
        const isBest = r.key !== 'minimums' && !r.sim.neverPaysOff && Math.abs(r.sim.totalInterest - bestInterest) < 1;
        return `
          <div class="cmp-row ${isActive ? 'is-active' : ''}">
            <div class="cmp-top">
              <span class="cmp-name">
                ${r.label}
                ${isActive ? '<span class="cmp-tag">Active</span>' : ''}
                ${isBest && !isActive ? '<span class="cmp-tag cmp-tag-muted">Lowest cost</span>' : ''}
              </span>
              <span class="cmp-metrics">
                <strong>${fmtCurrency(r.sim.totalInterest)}${r.sim.neverPaysOff ? '+' : ''}</strong> ·
                ${r.sim.neverPaysOff ? '50+ yr' : fmtDuration(r.sim.months)}
              </span>
            </div>
            <div class="cmp-bar-track">
              <div class="cmp-bar-fill" style="width:${pct.toFixed(1)}%; background:${r.color}"></div>
            </div>
          </div>
        `;
      })
      .join('');
  }

  // Payoff Timeline (Gantt-style bars)
  function renderTimeline(sim) {
    if (!sim || sim.loans.length === 0) {
      els.timelineContainer.innerHTML = '<div class="empty-state">Your payoff order will appear here.</div>';
      return;
    }

    const sorted = [...sim.loans].sort((a, b) => {
      const am = a.payoffMonth ?? MAX_MONTHS + 1;
      const bm = b.payoffMonth ?? MAX_MONTHS + 1;
      if (am !== bm) return am - bm;
      return b.initialBalance - a.initialBalance;
    });

    const maxMonths = Math.max(1, ...sorted.map((l) => l.payoffMonth ?? sim.months));

    els.timelineContainer.innerHTML = sorted
      .map((l) => {
        const m = l.payoffMonth ?? sim.months;
        const pct = Math.max(6, (m / maxMonths) * 100);
        const dateLabel = l.payoffMonth ? fmtMonthYear(addMonths(sim.startDate, l.payoffMonth)) : '50+ yr';
        return `
          <div class="timeline-row">
            <div class="timeline-label">
              <span class="loan-color-dot" style="background:${l.color}"></span>
              <div style="min-width:0">
                <div class="timeline-name">${escapeHtml(l.name)}</div>
                <div class="timeline-sub">${fmtCurrency(l.initialBalance)} · ${l.apr.toFixed(2)}%</div>
              </div>
            </div>
            <div class="timeline-track">
              <div class="timeline-bar" style="width:${pct.toFixed(1)}%; background:${l.color}">
                ${l.payoffMonth ? fmtDuration(l.payoffMonth) : '50+ yr'}
              </div>
            </div>
            <div class="timeline-right">
              <div class="timeline-date">${dateLabel}</div>
              <div class="timeline-interest">${fmtCurrency(l.interestPaid)} int</div>
            </div>
          </div>
        `;
      })
      .join('');
  }

  // Schedule Table
  function renderScheduleTable(sim) {
    if (!sim || sim.loans.length === 0 || sim.history.length < 2) {
      els.scheduleTbody.innerHTML =
        '<tr><td colspan="6" style="text-align:center;color:#818fa3;padding:24px">No schedule to show.</td></tr>';
      return;
    }

    const loanById = Object.fromEntries(sim.loans.map((l) => [l.id, l]));
    const rows = [];

    if (state.scheduleMode === 'yearly') {
      const byYear = new Map();
      for (const pt of sim.history) {
        if (pt.month === 0) continue;
        const yr = pt.date.getFullYear();
        if (!byYear.has(yr)) {
          byYear.set(yr, {
            label: String(yr),
            payment: 0,
            principal: 0,
            interest: 0,
            remaining: pt.totalBalance,
            paidOff: [],
          });
        }
        const agg = byYear.get(yr);
        agg.payment += pt.payment;
        agg.principal += pt.principalPaid;
        agg.interest += pt.interestPaid;
        agg.remaining = pt.totalBalance;
        for (const id of pt.paidOffIds) agg.paidOff.push(loanById[id]?.name || 'Loan');
      }
      for (const row of byYear.values()) rows.push(row);
    } else {
      const limit = Math.min(sim.history.length, 241); // show up to 20 years of monthly rows
      for (let i = 1; i < limit; i++) {
        const pt = sim.history[i];
        rows.push({
          label: fmtMonthYear(pt.date),
          payment: pt.payment,
          principal: pt.principalPaid,
          interest: pt.interestPaid,
          remaining: pt.totalBalance,
          paidOff: pt.paidOffIds.map((id) => loanById[id]?.name || 'Loan'),
        });
      }
    }

    const truncatedMonthly = state.scheduleMode === 'monthly' && sim.history.length > 241;
    els.scheduleTbody.innerHTML =
      rows
        .map(
          (r) => `
        <tr>
          <td>${escapeHtml(r.label)}</td>
          <td class="num">${fmtCurrency(r.payment, state.scheduleMode === 'monthly' ? 2 : 0)}</td>
          <td class="num">${fmtCurrency(r.principal, state.scheduleMode === 'monthly' ? 2 : 0)}</td>
          <td class="num">${fmtCurrency(r.interest, state.scheduleMode === 'monthly' ? 2 : 0)}</td>
          <td class="num">${fmtCurrency(r.remaining, state.scheduleMode === 'monthly' ? 2 : 0)}</td>
          <td>${r.paidOff.map((n) => `<span class="milestone-text">${escapeHtml(n)}</span>`).join(', ')}</td>
        </tr>`
        )
        .join('') +
      (truncatedMonthly
        ? `<tr class="table-note-row"><td colspan="6">Showing first 240 months. Export CSV or switch to Yearly for the full schedule.</td></tr>`
        : '');
  }

  // Event listeners
  els.monthlyInput.addEventListener('input', (e) => {
    const val = Math.max(0, Number(e.target.value) || 0);
    state.monthlyPayment = val;
    updateAll();
  });

  els.monthlySlider.addEventListener('input', (e) => {
    const val = Math.max(0, Number(e.target.value) || 0);
    state.monthlyPayment = val;
    els.monthlyInput.value = val;
    updateAll();
  });

  document.querySelectorAll('.seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.strategy = btn.dataset.strategy;
      updateAll();
    });
  });

  document.querySelectorAll('[data-chart]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.chartMode = btn.dataset.chart;
      updateAll();
    });
  });

  document.querySelectorAll('[data-schedule]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.scheduleMode = btn.dataset.schedule;
      updateAll();
    });
  });

  els.btnAddLoan.addEventListener('click', () => {
    const newId = `loan-${Date.now()}`;
    state.loans.push({
      id: newId,
      name: `Loan ${state.loans.length + 1}`,
      balance: 5000,
      minPayment: 120,
      apr: 7.5,
    });
    // Ensure monthly payment stays at least the new minimum if user hasn't cleared
    const totalMin = state.loans.reduce((s, l) => s + (Number(l.minPayment) || 0), 0);
    if (state.monthlyPayment < totalMin) {
      state.monthlyPayment = Math.ceil(totalMin);
    }
    renderLoansList();
    updateAll();
  });

  els.loansList.addEventListener('input', (e) => {
    const card = e.target.closest('.loan-item');
    if (!card) return;
    const loan = state.loans.find((l) => l.id === card.dataset.id);
    if (!loan) return;
    const field = e.target.dataset.field;
    if (field === 'name') {
      loan.name = e.target.value;
    } else if (field === 'balance' || field === 'minPayment') {
      loan[field] = Math.max(0, Number(e.target.value) || 0);
    } else if (field === 'apr') {
      loan.apr = Math.max(0, Math.min(100, Number(e.target.value) || 0));
    }
    updateAll();
  });

  els.loansList.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-action="remove"]');
    if (!btn) return;
    const card = btn.closest('.loan-item');
    if (!card) return;
    const loan = state.loans.find((l) => l.id === card.dataset.id);
    if (!loan) return;
    const label = loan.name.trim() || 'this loan';
    const ok = await openConfirmDialog({
      title: 'Remove loan?',
      message: `Remove "${label}" from your payoff plan?`,
      confirmLabel: 'Remove',
      destructive: true,
    });
    if (!ok) return;
    state.loans = state.loans.filter((l) => l.id !== loan.id);
    renderLoansList();
    updateAll();
  });

  els.btnPrint.addEventListener('click', () => {
    window.print();
  });

  els.btnExportCsv.addEventListener('click', () => {
    const sim = lastSimulation?.simActive;
    if (!sim || sim.loans.length === 0 || sim.history.length < 2) return;
    const loanById = Object.fromEntries(sim.loans.map((l) => [l.id, l]));
    const csvCell = (val) => {
      const str = String(val);
      const safe = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
      return `"${safe.replace(/"/g, '""')}"`;
    };
    const lines = [['Month', 'Date', 'Payment', 'Principal', 'Interest', 'Remaining Balance', 'Paid Off'].join(',')];
    for (let i = 1; i < sim.history.length; i++) {
      const pt = sim.history[i];
      const paidOff = pt.paidOffIds.map((id) => loanById[id]?.name || 'Loan').join('; ');
      lines.push([
        pt.month,
        csvCell(fmtMonthYear(pt.date)),
        pt.payment.toFixed(2),
        pt.principalPaid.toFixed(2),
        pt.interestPaid.toFixed(2),
        pt.totalBalance.toFixed(2),
        csvCell(paidOff),
      ].join(','));
    }
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `unbury-payoff-${state.strategy}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  });

  function openConfirmDialog({ title, message, confirmLabel, destructive = false }) {
    return new Promise((resolve) => {
      const dialog = els.confirmDialog;
      els.confirmTitle.textContent = title;
      els.confirmMessage.textContent = message;
      els.confirmOk.textContent = confirmLabel;
      els.confirmOk.classList.toggle('is-danger', destructive);

      const handleClose = () => {
        dialog.removeEventListener('close', handleClose);
        dialog.removeEventListener('click', handleBackdrop);
        resolve(dialog.returnValue === 'confirm');
      };

      const handleBackdrop = (e) => {
        if (e.target === dialog) {
          dialog.close('cancel');
        }
      };

      dialog.returnValue = 'cancel';
      dialog.addEventListener('close', handleClose);
      dialog.addEventListener('click', handleBackdrop);
      dialog.showModal();
      els.confirmCancel.focus();
    });
  }

  els.btnResetDemo.addEventListener('click', async () => {
    const ok = await openConfirmDialog({
      title: 'Reset to example loans?',
      message: 'This replaces your current loans and monthly payment with the sample data.',
      confirmLabel: 'Reset example',
    });
    if (!ok) return;
    state = structuredClone(DEFAULT_STATE);
    els.monthlyInput.value = state.monthlyPayment;
    renderLoansList();
    updateAll();
  });

  els.btnClearAll.addEventListener('click', async () => {
    if (state.loans.length === 0 && state.monthlyPayment === 0) return;
    const ok = await openConfirmDialog({
      title: 'Clear all loans?',
      message: 'This removes every loan and resets your monthly payment to $0.',
      confirmLabel: 'Clear all',
      destructive: true,
    });
    if (!ok) return;
    state.loans = [];
    state.monthlyPayment = 0;
    els.monthlyInput.value = 0;
    renderLoansList();
    updateAll();
  });

  // Re-render SVG chart on resize for crisp proportions
  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (lastSimulation) {
        renderMainChart(lastSimulation.simActive, lastSimulation.simMinimums);
      }
    }, 100);
  });

  // Initial render
  renderLoansList();
  els.monthlyInput.value = state.monthlyPayment;
  updateAll();
})();
