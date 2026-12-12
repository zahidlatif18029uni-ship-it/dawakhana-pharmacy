const express = require("express");
const cors = require("cors");
const path = require("path");
const pool = require("./db");
require("dotenv").config();

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

app.get("/api/health", async (req, res) => {
  try {
    await pool.query("SELECT 1");
    res.json({ ok: true, message: "Connected to PharmaInventoryDB" });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post("/api/auth/login", async (req, res) => {
  const { username, password } = req.body;
  if (!username || !password) {
    return res.status(400).json({ ok: false, error: "Username and password are required." });
  }

  try {
    const [rows] = await pool.query(
      `SELECT UserID, FullName, Username, Role, IsActive
       FROM Users
       WHERE LOWER(Username) = LOWER(?) AND PasswordHash = ? AND IsActive = 1
       LIMIT 1`,
      [String(username).trim(), String(password)]
    );

    if (!rows.length) {
      return res.status(401).json({ ok: false, error: "Invalid username or password." });
    }

    res.json({ ok: true, user: rows[0] });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.get("/api/meta", async (req, res) => {
  try {
    const [medicines] = await pool.query(
      "SELECT MedicineID, MedicineSKU, MedicineName, ReorderThreshold FROM Medicines ORDER BY MedicineName"
    );
    const [purchaseOrders] = await pool.query(
      `SELECT po.POID, s.SupplierName, po.Status
       FROM PurchaseOrders po
       JOIN Suppliers s ON po.SupplierID = s.SupplierID
       ORDER BY po.POID DESC`
    );
    res.json({ medicines, purchaseOrders });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get("/api/stock", async (req, res) => {
  try {
    const [rows] = await pool.query("SELECT * FROM vw_ActiveUnexpiredStock");
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get("/api/batches", async (req, res) => {
  try {
    const [rows] = await pool.query(`
      SELECT
        b.BatchID,
        b.BatchNumber,
        b.MedicineID,
        m.MedicineName,
        m.MedicineSKU,
        b.ManufacturingDate,
        b.ExpiryDate,
        b.QuantityInStock,
        b.UnitPrice,
        DATEDIFF(b.ExpiryDate, CURDATE()) AS DaysUntilExpiry,
        CASE
          WHEN b.ExpiryDate < CURDATE() THEN 'EXPIRED'
          WHEN DATEDIFF(b.ExpiryDate, CURDATE()) <= 30 THEN 'NEAR EXPIRY'
          ELSE 'VALID'
        END AS ExpiryStatus
      FROM Batches b
      JOIN Medicines m ON b.MedicineID = m.MedicineID
      ORDER BY b.ExpiryDate ASC, b.BatchID ASC
    `);
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get("/api/alerts/reorder", async (req, res) => {
  try {
    const [rows] = await pool.query("SELECT * FROM vw_ReorderAlerts");
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/sales/dispense", async (req, res) => {
  const { userId, batchId, quantity, discount = 0 } = req.body;
  if (!userId) {
    return res.status(401).json({ ok: false, error: "Please login first to dispense medicines." });
  }

  try {
    await pool.query("CALL sp_ProcessDispenseSale(?, ?, ?, ?)", [
      Number(userId),
      Number(batchId),
      Number(quantity),
      Number(discount || 0),
    ]);

    const [[latest]] = await pool.query(
      "SELECT InvoiceID, TotalAmount AS NetTotal FROM SalesInvoices ORDER BY InvoiceID DESC LIMIT 1"
    );

    res.json({
      ok: true,
      sale: latest || { InvoiceID: "NEW", NetTotal: 0 },
    });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.sqlMessage || err.message });
  }
});

app.post("/api/batches/receive", async (req, res) => {
  const { poId, medicineId, batchNumber, mfgDate, expDate, quantity, unitPrice } = req.body;
  try {
  const [rows] = await pool.query(
      "CALL sp_ReceiveSupplierBatch(?, ?, ?, ?, ?, ?, ?)",
      [
        poId ? Number(poId) : null,
        Number(medicineId),
        String(batchNumber).trim(),
        mfgDate,
        expDate,
        Number(quantity),
        Number(unitPrice),
      ]
    );
    const resultRow = Array.isArray(rows) ? rows[0]?.[0] : rows?.[0];
    res.json({
      ok: true,
      batch: {
        NewBatchID: resultRow?.NewBatchID ?? null,
        BatchNumber: String(batchNumber).trim(),
      },
    });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.sqlMessage || err.message });
  }
});

app.delete("/api/batches/:id", async (req, res) => {
  const batchId = Number(req.params.id);
  try {
    const [result] = await pool.query("DELETE FROM Batches WHERE BatchID = ?", [batchId]);
    if (result.affectedRows === 0) {
      return res.status(404).json({ ok: false, error: "Batch not found" });
    }
    res.json({ ok: true, message: "Batch disposed and audited" });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.sqlMessage || err.message });
  }
});

app.get("/api/reports", async (req, res) => {
  try {
    let dailySales = [];
    try {
      const [rows] = await pool.query("SELECT * FROM vw_DailySalesReport LIMIT 14");
      dailySales = rows;
    } catch {
      dailySales = [];
    }

    let invoices = [];
    try {
      const [rows] = await pool.query("SELECT * FROM SalesInvoices ORDER BY 1 DESC LIMIT 10");
      invoices = rows.map((r) => ({
        InvoiceID: r.InvoiceID ?? r.SaleID ?? r.ID ?? "—",
        Discount: Number(r.Discount ?? r.DiscountAmount ?? 0),
        TotalAmount: Number(r.TotalAmount ?? r.NetAmount ?? r.NetTotal ?? r.GrandTotal ?? 0),
      }));
    } catch {
      invoices = [];
    }

    let disposals = [];
    try {
      const [rows] = await pool.query("SELECT * FROM DisposalLogs ORDER BY 1 DESC LIMIT 10");
      disposals = rows.map((r) => ({
        BatchNumber: r.BatchNumber ?? r.BatchCode ?? r.BatchID ?? "—",
        DisposedQuantity: Number(r.DisposedQuantity ?? r.QuantityDisposed ?? r.Quantity ?? 0),
        Reason: r.Reason ?? r.DisposalReason ?? r.Notes ?? "Disposed",
      }));
    } catch {
      disposals = [];
    }

    res.json({ dailySales, invoices, disposals });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Server running at http://localhost:${PORT}`);
});