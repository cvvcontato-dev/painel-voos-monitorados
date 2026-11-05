const express = require('express');
const multer = require('multer');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const db = require('../database');
const { extractVoucher } = require('../services/voucherExtractor');
const { validate } = require('../services/voucherSchema');
const { normalize } = require('../services/voucherNormalizer');
const { renderVoucher } = require('../services/voucherRenderer');
const { uploadsDir } = require('../helpers/voucherWorkspace');
const notifier = require('../services/notifier');
const { sign: signVoucherToken } = require('../helpers/voucherToken');
const { combineVouchers } = require('../services/voucherCombiner');
const { extractAndValidate, saveVoucher } = require('../helpers/voucherStore');
const pdfStore = require('../services/voucherPdfStore');
const { uploadLimiter, aiLimiter, exportLimiter } = require('../middleware/rateLimiter');

const renderBaseUrl = () => process.env.PUBLIC_BASE_URL || `http://localhost:${process.env.PORT || 3000}`;

function storePdfInBackground(req, voucherId, userId) {
  (async () => {
    db.get(`SELECT unified_json FROM vouchers WHERE id = ? AND user_id = ?`, [voucherId, userId], async (err, row) => {
      if (err || !row) return;
      try {
        await pdfStore.ensure({ voucherId, unifiedJson: row.unified_json, cookieHeader: req.headers.cookie, baseUrl: renderBaseUrl() });
      } catch (e) {
        console.error('[VOUCHERS] pdf:', e && e.message);
      }
    });
  })().catch(e => console.error('[VOUCHERS] pdf:', e && e.message));
}

const router = express.Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024 } });

function audit(voucherId, userId, action, details, sourceHash) {
  db.run(
    `INSERT INTO voucher_audit_log (voucher_id, user_id, action, source_file_hash, details) VALUES (?, ?, ?, ?, ?)`,
    [voucherId, userId, action, sourceHash || null, details ? JSON.stringify(details) : null],
    (err) => { if (err) console.error('[VOUCHER-AUDIT] falha ao registrar', action, 'voucher', voucherId, err.message); }
  );
}

router.post('/', uploadLimiter, aiLimiter, upload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'arquivo obrigatório (campo "file")' });
  try {
    const unified = await extractAndValidate(req.file);
    const voucherId = await saveVoucher({ userId: req.session.userId, file: req.file, unified });
    audit(voucherId, req.session.userId, 'create', { filename: req.file.originalname }, unified.meta.sourceFileHash);
    storePdfInBackground(req, voucherId, req.session.userId);
    res.status(201).json({ id: voucherId, unified });
  } catch (err) {
    if (err && err.status && err.body) return res.status(err.status).json(err.body);
    console.error('[VOUCHERS] erro ao processar upload', err && err.message);
    res.status(500).json({ error: 'erro ao processar voucher' });
  }
});

// Combine: 2 a 8 arquivos no campo 'files', 2 a 8 roles no campo 'roles' (pareados por índice)
const uploadMulti = upload.array('files', 8);

router.post('/combine', uploadLimiter, aiLimiter, uploadMulti, async (req, res) => {
  const files = req.files || [];
  let roles = req.body?.roles;
  if (typeof roles === 'string') roles = [roles];
  roles = Array.isArray(roles) ? roles : [];

  if (files.length !== roles.length) return res.status(400).json({ error: 'files e roles precisam ter o mesmo tamanho' });
  if (files.length < 2 || files.length > 8) return res.status(400).json({ error: 'Envie entre 2 e 8 vouchers' });
  const VALID = ['ida', 'interno', 'volta'];
  if (roles.some(r => !VALID.includes(r))) return res.status(400).json({ error: 'tipo de voucher inválido' });
  if (roles.filter(r => r === 'ida').length !== 1) return res.status(400).json({ error: 'Envie exatamente 1 voucher de ida' });
  if (roles.filter(r => r === 'volta').length > 1) return res.status(400).json({ error: 'No máximo 1 voucher de volta' });

  try {
    // Extrai todos em paralelo. Se qualquer um falhar, nada é persistido.
    const unifiedList = await Promise.all(files.map(async (f, i) => {
      try {
        return await extractVoucher(f.buffer, f.mimetype);
      } catch (e) {
        e._voucherIndex = i; e._voucherRole = roles[i];
        throw e;
      }
    }));

    const items = unifiedList.map((voucher, i) => ({ voucher, role: roles[i] }));
    const unified = combineVouchers(items);

    const v = validate(unified);
    if (!v.ok) {
      console.error('[VOUCHERS] combine falhou na validação', v.errors);
      return res.status(422).json({ error: 'schema inválido após combinar', details: v.errors });
    }

    // Salva todos os arquivos originais + hash composto
    const ts = Date.now();
    const hashes = files.map(f => 'sha256:' + crypto.createHash('sha256').update(f.buffer).digest('hex'));
    const composedHash = `combine:${hashes.map(h => h.slice(7, 15)).join('+')}`.slice(0, 120);
    unified.meta.sourceFileHash = composedHash;

    const paths = files.map((f, i) => path.join(uploadsDir(), `${ts}-${roles[i]}-${hashes[i].slice(7, 15)}${path.extname(f.originalname) || ''}`));
    // Escrita atômica-ish: se uma escrita falhar no meio, remove as já gravadas.
    const written = [];
    try {
      paths.forEach((p, i) => { fs.writeFileSync(p, files[i].buffer); written.push(p); });
    } catch (writeErr) {
      written.forEach(p => { try { fs.unlinkSync(p); } catch (_) {} });
      throw writeErr;
    }
    const filePath = paths.join('|');

    db.run(
      `INSERT INTO vouchers (user_id, carrier, layout_version, source_file_path, source_file_hash, unified_json)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [req.session.userId, unified.carrier, unified.layoutVersion, filePath, composedHash, JSON.stringify(unified)],
      function (err) {
        if (err) {
          paths.forEach(p => fs.unlink(p, () => {}));
          console.error('[VOUCHERS] erro ao salvar voucher combinado', err.message);
          return res.status(500).json({ error: 'falha ao salvar voucher' });
        }
        audit(this.lastID, req.session.userId, 'create', {
          combined: true, roles, files: files.map(f => f.originalname)
        }, composedHash);
        storePdfInBackground(req, this.lastID, req.session.userId);
        res.status(201).json({ id: this.lastID, unified });
      }
    );
  } catch (err) {
    const idxInfo = err._voucherRole ? ` #${(err._voucherIndex ?? 0) + 1} (${err._voucherRole})` : '';
    console.error('[VOUCHERS] erro ao processar combine', err.message);
    if (err.code === 'gemini_unavailable' || /503|service unavailable|high demand/i.test(err.message)) {
      return res.status(503).json({ error: `Serviço de extração (Gemini) com alta demanda ao ler o voucher${idxInfo}. Tente em instantes.`, retryable: true });
    }
    if (/\b402\b|payment required|credits are depleted/i.test(err.message)) {
      return res.status(402).json({ error: 'Créditos da IA esgotados. Recarregue o saldo no Google AI Studio (ai.studio) e tente novamente.', retryable: false });
    }
    if (/quota|exceeded/i.test(err.message)) {
      return res.status(429).json({ error: `Cota da API Gemini esgotada ao ler o voucher${idxInfo}.`, retryable: true });
    }
    // Erros de validação do combiner (ex: "Envie exatamente 1 voucher de ida") → 400
    if (/ida|volta|2 e 8|combinar/i.test(err.message)) {
      return res.status(400).json({ error: err.message });
    }
    res.status(502).json({ error: `Não consegui ler o voucher${idxInfo}. ${err.message}` });
  }
});

router.get('/', (req, res) => {
  db.all(
    `SELECT id, carrier, layout_version, unified_json, created_at, updated_at FROM vouchers WHERE user_id = ? ORDER BY id DESC LIMIT 100`,
    [req.session.userId],
    (err, rows) => {
      if (err) { console.error('[VOUCHERS] erro ao listar', err.message); return res.status(500).json({ error: 'erro ao listar vouchers' }); }
      const enriched = (rows || []).map(r => {
        let meta = {};
        try {
          if (r.unified_json) {
            const parsed = JSON.parse(r.unified_json);
            const p0 = parsed.passengers?.[0]?.name || '';
            const t0 = parsed.trips?.[0];
            const tLast = parsed.trips?.[parsed.trips.length - 1];
            const orig = parsed.route?.origin || t0?.departure?.airport || t0?.origin || '';
            const dest = parsed.route?.destination || tLast?.arrival?.airport || t0?.destination || '';
            const depDate = t0?.departure?.datetime || t0?.departureDate || (t0?.departureTime ? String(t0.departureTime).split('T')[0] : '');
            meta = {
              locator: parsed.reservation?.locator || '',
              passenger: p0,
              route: (orig && dest) ? `${orig} → ${dest}` : (orig || dest || ''),
              origin: orig,
              destination: dest,
              departureDate: depDate,
              tripsCount: parsed.trips?.length || 0
            };
          }
        } catch (_) {}
        return {
          id: r.id,
          carrier: r.carrier,
          layout_version: r.layout_version,
          created_at: r.created_at,
          updated_at: r.updated_at,
          ...meta
        };
      });
      res.json(enriched);
    }
  );
});

router.get('/settings', (req, res) => {
  db.get(`SELECT contact_phone, contact_email, contact_site, contact_extra, updated_at FROM voucher_settings WHERE id = 1`,
    (err, row) => {
      if (err) { console.error('[VOUCHERS] erro ao buscar settings', err.message); return res.status(500).json({ error: 'erro ao buscar configurações' }); }
      res.json(row || { contact_phone: '', contact_email: '', contact_site: '', contact_extra: '' });
    });
});

router.put('/settings', (req, res) => {
  const { contact_phone = '', contact_email = '', contact_site = '', contact_extra = '' } = req.body || {};
  db.run(
    `UPDATE voucher_settings SET contact_phone = ?, contact_email = ?, contact_site = ?, contact_extra = ?, updated_at = datetime('now') WHERE id = 1`,
    [contact_phone, contact_email, contact_site, contact_extra],
    function (err) {
      if (err) { console.error('[VOUCHERS] erro ao salvar settings', err.message); return res.status(500).json({ error: 'erro ao salvar configurações' }); }
      res.json({ contact_phone, contact_email, contact_site, contact_extra });
    }
  );
});

// --- Vendedores para mensagens de atendimento / WhatsApp ---
router.get('/sellers', (req, res) => {
  db.all('SELECT id, name FROM voucher_sellers ORDER BY id ASC', [], (err, rows) => {
    if (err) return res.status(500).json({ error: 'erro ao listar vendedores' });
    res.json(rows || []);
  });
});

router.post('/sellers', (req, res) => {
  const name = (req.body?.name || '').trim();
  if (!name) return res.status(400).json({ error: 'nome obrigatório' });
  db.run('INSERT OR IGNORE INTO voucher_sellers (name) VALUES (?)', [name], function(err) {
    if (err) return res.status(500).json({ error: 'erro ao salvar vendedor' });
    db.get('SELECT id, name FROM voucher_sellers WHERE name = ?', [name], (gErr, row) => {
      if (gErr || !row) return res.status(500).json({ error: 'erro ao recuperar vendedor' });
      res.json(row);
    });
  });
});

router.delete('/sellers/:id', (req, res) => {
  db.run('DELETE FROM voucher_sellers WHERE id = ?', [req.params.id], function(err) {
    if (err) return res.status(500).json({ error: 'erro ao excluir vendedor' });
    res.json({ success: true });
  });
});

router.get('/:id', (req, res) => {
  db.get(
    `SELECT * FROM vouchers WHERE id = ? AND user_id = ?`,
    [req.params.id, req.session.userId],
    (err, row) => {
      if (err) { console.error('[VOUCHERS] erro ao buscar voucher', err.message); return res.status(500).json({ error: 'erro ao buscar voucher' }); }
      if (!row) return res.status(404).json({ error: 'não encontrado' });
      row.unified = JSON.parse(row.unified_json);
      delete row.unified_json;
      delete row.source_file_path; // server-only path, não expor
      const baseUrl = process.env.PUBLIC_BASE_URL || `${req.protocol}://${req.get('host')}`;
      const token = signVoucherToken(row.id);
      row.itinerario_token = token;
      row.itinerario_url = `${baseUrl}/itinerario/${token}`;
      res.json(row);
    }
  );
});

router.get('/:id/export', exportLimiter, async (req, res) => {
  const format = (req.query.format || 'pdf').toLowerCase();
  if (!['pdf', 'png'].includes(format)) return res.status(400).json({ error: 'format inválido' });
  db.get(`SELECT id, unified_json FROM vouchers WHERE id = ? AND user_id = ?`, [req.params.id, req.session.userId], async (err, row) => {
    if (err) { console.error('[VOUCHERS] erro ao buscar para export', err.message); return res.status(500).json({ error: 'erro ao buscar voucher' }); }
    if (!row) return res.status(404).json({ error: 'não encontrado' });
    try {
      const baseUrl = process.env.PUBLIC_BASE_URL || `http://localhost:${process.env.PORT || 3000}`;
      if (format === 'pdf') {
        const outPath = await pdfStore.ensure({
          voucherId: req.params.id,
          unifiedJson: row.unified_json,
          cookieHeader: req.headers.cookie,
          baseUrl
        });
        audit(req.params.id, req.session.userId, 'export', { format }, null);
        return res.download(outPath, (err) => {
          if (err) console.error('[VOUCHERS] erro ao enviar export', err.message);
        });
      }
      const outPath = await renderVoucher({
        voucherId: req.params.id, format,
        cookieHeader: req.headers.cookie, baseUrl
      });
      audit(req.params.id, req.session.userId, 'export', { format }, null);
      res.download(outPath, (err) => {
        // Always cleanup the export file — exports are ephemeral
        require('fs').unlink(outPath, () => {});
        if (err) console.error('[VOUCHERS] erro ao enviar export', err.message);
      });
    } catch (e) {
      console.error('[VOUCHERS] falha no export', e.message);
      res.status(500).json({ error: 'falha ao gerar export' });
    }
  });
});

router.put('/:id', (req, res) => {
  const unified = req.body && req.body.unified;
  if (!unified) return res.status(400).json({ error: 'campo "unified" obrigatório' });
  const norm = normalize(unified);
  const v = validate(norm);
  if (!v.ok) return res.status(422).json({ error: 'schema inválido', details: v.errors });
  db.run(
    `UPDATE vouchers SET unified_json = ?, layout_version = ?, updated_at = datetime('now') WHERE id = ? AND user_id = ?`,
    [JSON.stringify(norm), norm.layoutVersion, req.params.id, req.session.userId],
    function (err) {
      if (err) { console.error('[VOUCHERS] erro ao atualizar voucher', err.message); return res.status(500).json({ error: 'erro ao atualizar voucher' }); }
      if (this.changes === 0) return res.status(404).json({ error: 'não encontrado' });
      audit(req.params.id, req.session.userId, 'update', null, null);
      storePdfInBackground(req, req.params.id, req.session.userId);
      res.json({ id: Number(req.params.id), unified: norm });
    }
  );
});

router.delete('/:id', (req, res) => {
  db.get(`SELECT source_file_path FROM vouchers WHERE id = ? AND user_id = ?`,
    [req.params.id, req.session.userId], (err, row) => {
      if (err) { console.error('[VOUCHERS] erro ao buscar voucher para delete', err.message); return res.status(500).json({ error: 'erro ao buscar voucher' }); }
      if (!row) return res.status(404).json({ error: 'não encontrado' });
      db.run(`DELETE FROM vouchers WHERE id = ? AND user_id = ?`, [req.params.id, req.session.userId], function (delErr) {
        if (delErr) { console.error('[VOUCHERS] erro ao deletar voucher', delErr.message); return res.status(500).json({ error: 'falha ao remover voucher' }); }
        if (this.changes === 0) return res.status(404).json({ error: 'não encontrado' });
        try {
          // source_file_path pode ser "path1|path2" no caso de voucher merged.
          const paths = String(row.source_file_path || '').split('|').filter(Boolean);
          paths.forEach(p => { if (fs.existsSync(p)) fs.unlinkSync(p); });
        } catch (e) { console.error('[VOUCHERS] arquivo órfão após delete', row.source_file_path, e.message); }
        try { require('../services/voucherPdfStore').purge(req.params.id); } catch (e) { console.error('[VOUCHERS] PDF guardado órfão após delete', req.params.id, e.message); }
        audit(req.params.id, req.session.userId, 'delete', null, null);
        res.status(204).end();
      });
    });
});

router.post('/:id/send-email', async (req, res) => {
  let raw = req.body?.emails;
  if (Array.isArray(raw)) raw = raw.join(',');
  if (typeof raw !== 'string' || !raw.trim()) {
    return res.status(400).json({ error: 'destinatários obrigatórios' });
  }
  const emails = Array.from(new Set(
    raw.split(',').map(s => s.trim().toLowerCase()).filter(Boolean)
  ));
  const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (!emails.length || emails.some(e => !EMAIL_RE.test(e))) {
    return res.status(400).json({ error: 'e-mail inválido' });
  }
  const customMessage = typeof req.body?.message === 'string' ? req.body.message : '';

  db.get(`SELECT * FROM vouchers WHERE id = ? AND user_id = ?`, [req.params.id, req.session.userId], async (err, row) => {
    if (err) { console.error('[VOUCHERS] erro ao buscar para envio', err.message); return res.status(500).json({ error: 'erro ao buscar voucher' }); }
    if (!row) return res.status(404).json({ error: 'não encontrado' });
    let unified;
    try { unified = JSON.parse(row.unified_json); } catch { return res.status(500).json({ error: 'voucher corrompido' }); }

    db.get(`SELECT contact_phone, contact_email, contact_site, contact_extra FROM voucher_settings WHERE id = 1`, async (sErr, settingsRow) => {
      const settings = settingsRow || {};
      let pdfPath = null;
      try {
        const baseUrl = process.env.PUBLIC_BASE_URL || `http://localhost:${process.env.PORT || 3000}`;
        pdfPath = await pdfStore.ensure({
          voucherId: req.params.id,
          unifiedJson: row.unified_json,
          cookieHeader: req.headers.cookie,
          baseUrl
        });
        // As URLs de check-in por grupo de reserva são derivadas dentro de
        // buildVoucherEmailHtml (via buildReservationGroups + manageBookingUrl).
        const itinerarioUrl = `${baseUrl}/itinerario/${signVoucherToken(req.params.id)}`;
        const result = await notifier.sendVoucherEmail({
          to: emails,
          bcc: process.env.EMAIL_USER || null,
          voucherData: unified,
          settings,
          attachmentPath: pdfPath,
          customMessage,
          itinerarioUrl
        });
        if (result.sucesso) {
          audit(req.params.id, req.session.userId, 'email_sent', { to: emails, bcc: !!process.env.EMAIL_USER, subject: result.subject, messageId: result.messageId }, null);
          res.json({ sent: emails.length, messageId: result.messageId, subject: result.subject });
        } else {
          audit(req.params.id, req.session.userId, 'email_failed', { to: emails, erro: result.erro }, null);
          res.status(500).json({ error: 'falha ao enviar e-mail', details: result.erro });
        }
      } catch (e) {
        console.error('[VOUCHERS] erro no fluxo de envio', e.message);
        audit(req.params.id, req.session.userId, 'email_failed', { to: emails, erro: e.message }, null);
        res.status(500).json({ error: 'falha ao processar envio' });
      }
    });
  });
});

module.exports = router;
