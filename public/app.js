const SESSION_KEY = "dawakhana_session_user";
const isDashboardPage = window.location.pathname.endsWith("/dashboard.html");

let currentUser = null;
let cachedStock = [];
let cachedBatches = [];
let charts = { doughnut: null, stockBar: null, categoryBar: null };

const api = {
  health: () => fetch("/api/health").then((r) => r.json()),
  login: (payload) =>
    fetch("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }).then((r) => r.json()),
  meta: () => fetch("/api/meta").then((r) => r.json()),
  stock: () => fetch("/api/stock").then((r) => r.json()),
  batches: () => fetch("/api/batches").then((r) => r.json()),
  reorder: () => fetch("/api/alerts/reorder").then((r) => r.json()),
  reports: () => fetch("/api/reports").then((r) => r.json()),
};

function initSlowScrollReveal() {
  const observer = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          entry.target.classList.add("is-visible");
        } else {
          entry.target.classList.remove("is-visible");
        }
      });
    },
    { threshold: 0.1, rootMargin: "0px 0px -36px 0px" }
  );

  document.querySelectorAll(".reveal-on-scroll").forEach((el) => observer.observe(el));
}

function showToast(message, type = "ok") {
  const container = document.getElementById("toastContainer");
  if (!container) return;
  const toast = document.createElement("div");
  toast.className = `toast ${type}`;
  toast.textContent = message;
  container.appendChild(toast);
  setTimeout(() => toast.remove(), 4200);
}

function statusBadge(status) {
  if (status === "EXPIRED") return `<span class="badge expired">EXPIRED</span>`;
  if (status === "NEAR EXPIRY") return `<span class="badge near">NEAR EXPIRY</span>`;
  return `<span class="badge valid">VALID</span>`;
}

function formatDate(raw) {
  return String(raw || "").slice(0, 10);
}

function calcShelfLifePct(mfgRaw, expRaw) {
  const mfg = new Date(mfgRaw).getTime();
  const exp = new Date(expRaw).getTime();
  const now = Date.now();
  if (!mfg || !exp || exp <= mfg) return 0;
  const total = exp - mfg;
  const remaining = Math.max(0, exp - now);
  return Math.min(100, Math.round((remaining / total) * 100));
}

function updateBillPreview() {
  const batchId = Number(document.getElementById("saleBatch").value);
  const qty = Math.max(0, Number(document.getElementById("saleQty").value || 0));
  const discount = Math.max(0, Number(document.getElementById("saleDiscount").value || 0));

  const batch = cachedStock.find((b) => Number(b.BatchID) === batchId);
  if (!batch) {
    document.getElementById("previewUtilPct").textContent = "0% of batch";
    document.getElementById("previewStock").textContent = "—";
    document.getElementById("previewGross").textContent = "$0.00";
    document.getElementById("previewNet").textContent = "$0.00";
    return;
  }

  const avail = Number(batch.QuantityInStock) || 0;
  const utilPct = avail > 0 ? Math.min(100, Math.round((qty / avail) * 100)) : 0;
  const gross = Number(batch.UnitPrice) * qty;
  const net = Math.max(0, gross - discount);

  document.getElementById("previewUtilPct").textContent = `${utilPct}% of batch`;
  document.getElementById("previewStock").textContent = `${avail} units`;
  document.getElementById("previewGross").textContent = `$${gross.toFixed(2)}`;
  document.getElementById("previewNet").textContent = `$${net.toFixed(2)}`;
}

async function checkHealth() {
  const el = document.getElementById("dbStatus");
  if (!el) return;
  try {
    const data = await api.health();
    if (data.ok) {
      el.textContent = "MySQL Connected";
      el.className = "db-pill ok";
    } else {
      el.textContent = "DB Error";
      el.className = "db-pill err";
    }
  } catch {
    el.textContent = "Offline";
    el.className = "db-pill err";
  }
}

async function loadMeta() {
  const meta = await api.meta();
  document.getElementById("receiveMedicine").innerHTML = meta.medicines
    .map((m) => `<option value="${m.MedicineID}">${m.MedicineName} (${m.MedicineSKU})</option>`)
    .join("");

  document.getElementById("receivePO").innerHTML =
    `<option value="">-- Direct Intake --</option>` +
    meta.purchaseOrders
      .map((p) => `<option value="${p.POID}">PO #${p.POID} • ${p.SupplierName} [${p.Status}]</option>`)
      .join("");
}

function renderCharts(stock, batches, reorder) {
  if (typeof Chart === "undefined") return;

  const validCount = batches.filter((b) => b.ExpiryStatus === "VALID" && b.QuantityInStock > 0).length;
  const nearCount = batches.filter((b) => b.ExpiryStatus === "NEAR EXPIRY" && b.QuantityInStock > 0).length;
  const expiredCount = batches.filter((b) => b.ExpiryStatus === "EXPIRED" && b.QuantityInStock > 0).length;
  const totalCount = Math.max(1, validCount + nearCount + expiredCount);

  const validPct = Math.round((validCount / totalCount) * 100);
  const nearPct = Math.round((nearCount / totalCount) * 100);
  const expPct = Math.max(0, 100 - validPct - nearPct);

  document.getElementById("centerSafePct").textContent = `${validPct}%`;
  document.getElementById("chartHealthSummary").textContent = `${validCount + nearCount + expiredCount} Batches`;

  document.getElementById("healthLegendList").innerHTML = [
    { label: "Valid", count: validCount, pct: validPct, color: "#047857" },
    { label: "Near Expiry", count: nearCount, pct: nearPct, color: "#b45309" },
    { label: "Expired", count: expiredCount, pct: expPct, color: "#be123c" },
  ]
    .map(
      (item) => `
      <div class="legend-card">
        <div class="legend-top">
          <span>${item.label}</span>
          <span class="mono">${item.pct}% (${item.count})</span>
        </div>
        <div class="meter-track">
          <div class="meter-bar" style="width:${item.pct}%; background:${item.color}"></div>
        </div>
      </div>`
    )
    .join("");

  if (charts.doughnut) charts.doughnut.destroy();
  charts.doughnut = new Chart(document.getElementById("expiryDoughnutChart"), {
    type: "doughnut",
    data: {
      labels: ["Valid", "Near Expiry", "Expired"],
      datasets: [
        {
          data: [validCount, nearCount, expiredCount],
          backgroundColor: ["#047857", "#b45309", "#be123c"],
          borderColor: "#ffffff",
          borderWidth: 3,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      cutout: "72%",
      plugins: { legend: { display: false } },
    },
  });

  const medMap = {};
  stock.forEach((s) => {
    if (!medMap[s.MedicineName]) {
      medMap[s.MedicineName] = { name: s.MedicineName, qty: 0, threshold: 40 };
    }
    medMap[s.MedicineName].qty += Number(s.QuantityInStock || 0);
  });
  reorder.forEach((r) => {
    if (!medMap[r.MedicineName]) {
      medMap[r.MedicineName] = {
        name: r.MedicineName,
        qty: Number(r.ActiveUnexpiredQty || 0),
        threshold: Number(r.ReorderThreshold || 25),
      };
    } else {
      medMap[r.MedicineName].threshold = Number(r.ReorderThreshold || 25);
    }
  });

  const medItems = Object.values(medMap);
  if (charts.stockBar) charts.stockBar.destroy();
  charts.stockBar = new Chart(document.getElementById("stockBarChart"), {
    type: "bar",
    data: {
      labels: medItems.map((m) => m.name.replace(/\s+\d+mg|\s+\d+ml/gi, "")),
      datasets: [
        {
          label: "Active Units",
          data: medItems.map((m) => m.qty),
          backgroundColor: "#047857",
          borderRadius: 6,
        },
        {
          label: "Min Threshold",
          data: medItems.map((m) => m.threshold),
          backgroundColor: "#cbd5e1",
          borderRadius: 6,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { labels: { color: "#374151", font: { size: 11 } } } },
      scales: {
        x: { ticks: { color: "#576562" }, grid: { display: false } },
        y: { ticks: { color: "#576562" }, grid: { color: "#edf2ef" } },
      },
    },
  });

  const catMap = {};
  stock.forEach((s) => {
    catMap[s.CategoryName] = (catMap[s.CategoryName] || 0) + Number(s.StockValue || 0);
  });
  const catEntries = Object.entries(catMap).sort((a, b) => b[1] - a[1]);
  const totalVal = Math.max(1, catEntries.reduce((sum, [, v]) => sum + v, 0));

  document.getElementById("topCategoryBadge").textContent = catEntries.length
    ? `Top: ${catEntries[0][0]} (${Math.round((catEntries[0][1] / totalVal) * 100)}%)`
    : "No Stock";

  if (charts.categoryBar) charts.categoryBar.destroy();
  charts.categoryBar = new Chart(document.getElementById("categoryChart"), {
    type: "bar",
    data: {
      labels: catEntries.map(([cat]) => cat),
      datasets: [
        {
          label: "Valuation ($)",
          data: catEntries.map(([, val]) => Number(val.toFixed(2))),
          backgroundColor: ["#047857", "#10b981", "#b45309", "#64748b"],
          borderRadius: 8,
        },
      ],
    },
    options: {
      indexAxis: "y",
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            label: (ctx) => ` $${ctx.raw.toFixed(2)} (${Math.round((ctx.raw / totalVal) * 100)}%)`,
          },
        },
      },
      scales: {
        x: { ticks: { color: "#576562" }, grid: { color: "#edf2ef" } },
        y: { ticks: { color: "#111827" }, grid: { display: false } },
      },
    },
  });
}

function renderTables() {
  const query = document.getElementById("globalSearch").value.trim().toLowerCase();
  const statusFilter = document.getElementById("statusFilter").value;
  const canManageStock =
    currentUser && (currentUser.Role === "Admin" || currentUser.Role === "InventoryManager");

  const filterFn = (row) => {
    const matchesText =
      !query ||
      String(row.MedicineName || "").toLowerCase().includes(query) ||
      String(row.MedicineSKU || "").toLowerCase().includes(query) ||
      String(row.BatchNumber || "").toLowerCase().includes(query);

    const matchesStatus = statusFilter === "ALL" || row.ExpiryStatus === statusFilter;
    return matchesText && matchesStatus;
  };

  const filteredStock = cachedStock.filter(filterFn);
  const filteredBatches = cachedBatches.filter(filterFn);
  const totalActiveValue = Math.max(
    1,
    cachedStock.reduce((sum, s) => sum + Number(s.StockValue || 0), 0)
  );

  document.getElementById("stockTableBody").innerHTML = filteredStock.length
    ? filteredStock
        .map((b) => {
          const lifePct = calcShelfLifePct(b.ManufacturingDate, b.ExpiryDate);
          const valSharePct = Math.round((Number(b.StockValue || 0) / totalActiveValue) * 100);
          const barColor =
            b.ExpiryStatus === "NEAR EXPIRY" ? "#b45309" : lifePct < 35 ? "#b45309" : "#047857";

          return `
        <tr>
          <td class="mono"><strong>${b.BatchNumber}</strong></td>
          <td class="mono">${b.MedicineSKU}</td>
          <td><strong>${b.MedicineName}</strong></td>
          <td>${b.CategoryName}</td>
          <td class="mono">${formatDate(b.ExpiryDate)}</td>
          <td>
            <div class="meter-inline">
              <div class="meter-track"><div class="meter-bar" style="width:${lifePct}%; background:${barColor}"></div></div>
              <span class="mono">${lifePct}%</span>
            </div>
          </td>
          <td>${statusBadge(b.ExpiryStatus)}</td>
          <td><strong>${b.QuantityInStock}</strong></td>
          <td class="mono">${valSharePct}%</td>
          <td class="mono">$${Number(b.StockValue).toFixed(2)}</td>
        </tr>`;
        })
        .join("")
    : `<tr><td colspan="10">No matching active stock found.</td></tr>`;

  document.getElementById("allBatchesTableBody").innerHTML = filteredBatches.length
    ? filteredBatches
        .map(
          (b) => `
        <tr>
          <td class="mono">#${b.BatchID}</td>
          <td class="mono"><strong>${b.BatchNumber}</strong></td>
          <td><strong>${b.MedicineName}</strong></td>
          <td class="mono">${formatDate(b.ManufacturingDate)}</td>
          <td class="mono">${formatDate(b.ExpiryDate)}</td>
          <td>${b.DaysUntilExpiry} days</td>
          <td>${statusBadge(b.ExpiryStatus)}</td>
          <td><strong>${b.QuantityInStock}</strong></td>
          <td>
            <button class="btn-dispose" ${canManageStock ? "" : "disabled"} onclick="disposeBatch(${b.BatchID}, '${b.BatchNumber}')">
              Dispose Batch
            </button>
          </td>
        </tr>`
        )
        .join("")
    : `<tr><td colspan="9">No batches match the filter.</td></tr>`;
}

async function loadAll() {
  if (!currentUser) return;
  await checkHealth();
  const [stock, batches, reorder, reports] = await Promise.all([
    api.stock(),
    api.batches(),
    api.reorder(),
    api.reports(),
  ]);

  cachedStock = stock;
  cachedBatches = batches;

  const activeBatches = batches.filter((b) => b.QuantityInStock > 0);
  const unexpiredBatches = activeBatches.filter((b) => b.ExpiryStatus !== "EXPIRED");
  const healthPct = activeBatches.length
    ? Math.round((unexpiredBatches.length / activeBatches.length) * 100)
    : 100;

  const totalUnits = Math.max(
    1,
    stock.reduce((sum, s) => sum + Number(s.QuantityInStock || 0), 0)
  );
  const nearItems = stock.filter((s) => s.ExpiryStatus === "NEAR EXPIRY");
  const nearUnits = nearItems.reduce((sum, s) => sum + Number(s.QuantityInStock || 0), 0);
  const nearUnitsPct = stock.length ? Math.round((nearUnits / totalUnits) * 100) : 0;

  const totalMeds = Math.max(1, new Set(batches.map((b) => b.MedicineID)).size);
  const coveragePct = Math.max(0, Math.round(((totalMeds - reorder.length) / totalMeds) * 100));

  const stockValue = stock.reduce((sum, s) => sum + Number(s.StockValue || 0), 0);
  const nearValue = nearItems.reduce((sum, s) => sum + Number(s.StockValue || 0), 0);
  const safeValPct = stockValue > 0 ? Math.round(((stockValue - nearValue) / stockValue) * 100) : 100;

  document.getElementById("heroValidPct").textContent = `${healthPct}%`;
  document.getElementById("heroValBadge").textContent = `$${Math.round(stockValue).toLocaleString()}`;

  document.getElementById("kpiHealthPct").textContent = `${healthPct}%`;
  document.getElementById("kpiHealthBadge").textContent = `${unexpiredBatches.length}/${activeBatches.length} Safe`;
  document.getElementById("barHealth").style.width = `${healthPct}%`;
  document.getElementById("kpiActiveBatchesSub").textContent = `${unexpiredBatches.length} of ${activeBatches.length} stocked batches safe`;

  document.getElementById("kpiNearExpiry").textContent = `${nearItems.length} Batch${nearItems.length === 1 ? "" : "es"}`;
  document.getElementById("kpiNearBadge").textContent = `${nearUnitsPct}% Units`;
  document.getElementById("barNear").style.width = `${nearUnitsPct}%`;
  document.getElementById("kpiNearSub").textContent = `${nearUnitsPct}% of active units within 30d window`;

  document.getElementById("kpiCoveragePct").textContent = `${coveragePct}%`;
  document.getElementById("kpiReorderBadge").textContent = `${reorder.length} Alert${reorder.length === 1 ? "" : "s"}`;
  document.getElementById("barCoverage").style.width = `${coveragePct}%`;
  document.getElementById("kpiReorderSub").textContent = `${totalMeds - reorder.length} of ${totalMeds} medicines healthy`;

  document.getElementById("kpiStockValue").textContent = `$${stockValue.toFixed(2)}`;
  document.getElementById("kpiSafeValBadge").textContent = `${safeValPct}% Safe`;
  document.getElementById("barValue").style.width = `${safeValPct}%`;
  document.getElementById("kpiAtRiskVal").textContent = `$${nearValue.toFixed(2)} in near-expiry window`;

  document.getElementById("saleBatch").innerHTML = stock.length
    ? stock
        .map(
          (b) =>
            `<option value="${b.BatchID}">${b.MedicineName} • ${b.BatchNumber} (Exp ${formatDate(
              b.ExpiryDate
            )} | Qty: ${b.QuantityInStock} | $${Number(b.UnitPrice).toFixed(2)})</option>`
        )
        .join("")
    : `<option value="">No active batches available</option>`;

  updateBillPreview();
  renderCharts(stock, batches, reorder);
  renderTables();

  document.getElementById("reorderTableBody").innerHTML = reorder.length
    ? reorder
        .map((r) => {
          const fillPct = Math.min(
            100,
            Math.round((Number(r.ActiveUnexpiredQty) / Math.max(1, Number(r.ReorderThreshold))) * 100)
          );
          return `
        <tr>
          <td><strong>${r.MedicineName}</strong></td>
          <td>
            <div class="meter-inline">
              <div class="meter-track"><div class="meter-bar" style="width:${fillPct}%; background:#be123c"></div></div>
              <span class="mono">${fillPct}%</span>
            </div>
          </td>
          <td class="mono">${r.ActiveUnexpiredQty} / ${r.ReorderThreshold}</td>
        </tr>`;
        })
        .join("")
    : `<tr><td colspan="3">100% of medicines are above threshold.</td></tr>`;

  document.getElementById("disposalTableBody").innerHTML = reports.disposals.length
    ? reports.disposals
        .map(
          (d) => `
        <tr>
          <td class="mono"><strong>${d.BatchNumber}</strong></td>
          <td>${d.DisposedQuantity}</td>
          <td>${d.Reason}</td>
        </tr>`
        )
        .join("")
    : `<tr><td colspan="3">No batches disposed yet.</td></tr>`;

  document.getElementById("invoicesTableBody").innerHTML = reports.invoices.length
    ? reports.invoices
        .map(
          (inv) => `
        <tr>
          <td class="mono">#INV-${inv.InvoiceID}</td>
          <td class="mono">$${Number(inv.Discount).toFixed(2)}</td>
          <td class="mono"><strong>$${Number(inv.TotalAmount).toFixed(2)}</strong></td>
        </tr>`
        )
        .join("")
    : `<tr><td colspan="3">No POS sales recorded yet.</td></tr>`;
}

async function disposeBatch(batchId, batchNumber) {
  const res = await fetch(`/api/batches/${batchId}`, { method: "DELETE" });
  const data = await res.json();
  if (!data.ok) {
    showToast(data.error || "Disposal failed", "err");
    return;
  }
  showToast(`Batch ${batchNumber} disposed & logged by ${currentUser.FullName}.`, "ok");
  await loadAll();
}

if (!isDashboardPage) {
  document.getElementById("loginForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const username = document.getElementById("loginUsername").value.trim();
    const password = document.getElementById("loginPassword").value;

    const data = await api.login({ username, password });
    if (!data.ok) {
      showToast(data.error || "Login failed", "err");
      return;
    }

    localStorage.setItem(SESSION_KEY, JSON.stringify(data.user));
    document.getElementById("loginForm").reset();
    showToast(`Logged in as ${data.user.FullName} (${data.user.Role}). Opening new tab...`, "ok");
    window.open("/dashboard.html", "_blank", "noopener");
  });
}

if (isDashboardPage) {
  document.getElementById("logoutBtn").addEventListener("click", () => {
    localStorage.removeItem(SESSION_KEY);
    window.location.href = "/";
  });

  document.getElementById("globalSearch").addEventListener("input", renderTables);
  document.getElementById("statusFilter").addEventListener("change", renderTables);
  document.getElementById("saleBatch").addEventListener("change", updateBillPreview);
  document.getElementById("saleQty").addEventListener("input", updateBillPreview);
  document.getElementById("saleDiscount").addEventListener("input", updateBillPreview);

  document.getElementById("saleForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!currentUser) {
      showToast("Please login first.", "err");
      return;
    }

    const payload = {
      userId: currentUser.UserID,
      batchId: document.getElementById("saleBatch").value,
      quantity: document.getElementById("saleQty").value,
      discount: document.getElementById("saleDiscount").value,
    };

    const res = await fetch("/api/sales/dispense", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await res.json();

    if (data.ok) {
      showToast(
        `Invoice #${data.sale.InvoiceID} by ${currentUser.FullName} • Net: $${Number(data.sale.NetTotal).toFixed(2)}`,
        "ok"
      );
      await loadAll();
    } else {
      showToast(data.error || "Sale rejected", "err");
    }
  });

  document.getElementById("receiveForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const payload = {
      poId: document.getElementById("receivePO").value || null,
      medicineId: document.getElementById("receiveMedicine").value,
      batchNumber: document.getElementById("receiveBatchNo").value.trim(),
      mfgDate: document.getElementById("receiveMfg").value,
      expDate: document.getElementById("receiveExp").value,
      quantity: document.getElementById("receiveQty").value,
      unitPrice: document.getElementById("receivePrice").value,
    };

    const res = await fetch("/api/batches/receive", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await res.json();

    if (data.ok) {
      showToast(`Batch ${data.batch.BatchNumber} received by ${currentUser.FullName}.`, "ok");
      document.getElementById("receiveForm").reset();
      await loadMeta();
      await loadAll();
    } else {
      showToast(data.error || "Batch intake blocked", "err");
    }
  });

  document.getElementById("refreshBtn").addEventListener("click", async () => {
    await loadMeta();
    await loadAll();
    showToast("Data synced with MySQL.", "ok");
  });

  (async function initDashboard() {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) {
      window.location.href = "/";
      return;
    }

    try {
      currentUser = JSON.parse(raw);
    } catch {
      localStorage.removeItem(SESSION_KEY);
      window.location.href = "/";
      return;
    }

    document.getElementById("activeUserName").textContent = currentUser.FullName;
    document.getElementById("activeUserRole").textContent = `(${currentUser.Role})`;
    document.getElementById("posAccountableUser").textContent = `${currentUser.FullName} (${currentUser.Role})`;
    document.getElementById("posOperatorDisplay").value = `${currentUser.FullName} — ${currentUser.Role}`;

    const canManageStock =
      currentUser.Role === "Admin" || currentUser.Role === "InventoryManager";
    document.querySelectorAll("#receiveForm input, #receiveForm select, #receiveForm button").forEach((el) => {
      el.disabled = !canManageStock;
    });

    initSlowScrollReveal();
    await loadMeta();
    await loadAll();
  })();
}(function renderRolePolicies() {
  const badge = document.getElementById("active-role-badge");
  const list = document.getElementById("role-policy-list");
  if (!badge || !list) return;

  function detectRole() {
    const headerText = document.body.innerText || "";
    const match = headerText.match(/\b(Admin|InventoryManager|Pharmacist)\b/);

    const rawUser =
      window.currentUser ||
      JSON.parse(sessionStorage.getItem("user") || localStorage.getItem("user") || "null");

    const role = (
      rawUser?.Role ||
      rawUser?.role ||
      (match ? match[1] : "Pharmacist")
    ).trim();

    const username = (rawUser?.Username || rawUser?.username || "").trim();
    return { role, username };
  }

  function draw() {
    const { role, username } = detectRole();
    badge.textContent = username ? `${username} • ${role}` : role;

    const systemPolicies = [
      "FEFO Dispensing Protocol: Batches with the earliest expiration date are prioritized automatically in the dispensing queue.",
      "Expiry Enforcement: Expired batches are blocked from active dispensing and validated against expiration rules.",
      "Stock & Quantity Validation: Quantities must be greater than zero and cannot exceed available batch stock."
    ];

    const rolePolicies = {
      Admin: [
        "Administrator Privileges: Full operational access across POS dispensing, supplier batch intake, stock disposal, analytics, and audit logs."
      ],
      InventoryManager: [
        "Inventory Manager Privileges: Authorized to receive supplier batches, dispose of expired or damaged stock (logged in Disposal Audit), and perform POS dispensing.",
        "Operational Accountability: All batch intakes, disposals, and sales are recorded with authenticated staff attribution."
      ],
      Pharmacist: [
        "Pharmacist Privileges: Authorized to dispense valid, unexpired stock via POS and generate customer sales invoices.",
        "Inventory Restriction: Supplier batch intake and stock disposal actions are restricted for this role."
      ]
    };

    const points = [
      ...(rolePolicies[role] || rolePolicies.Pharmacist),
      ...systemPolicies
    ];

    list.innerHTML = points
      .map((pt, idx) => `<li class="${idx === 0 ? "active-rule" : ""}">${pt}</li>`)
      .join("");
  }

  draw();
  setTimeout(draw, 400);
})();