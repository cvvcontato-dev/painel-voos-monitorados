const express = require('express');
const multer = require('multer');
const fs = require('fs');
const path = require('path');
const ws = require('../helpers/promoWorkspace');
const { extract } = require('../services/geminiExtractor');
const { normalize } = require('../services/promoNormalizer');
const { validate, stripInternal } = require('../services/promoValidator');
const { buildMessage } = require('../services/whatsappMessage');
const { renderImage } = require('../services/promoRenderer');
const { listBackgrounds } = require('../services/backgroundResolver');
const { aiLimiter } = require('../middleware/rateLimiter');

const router = express.Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024 } });
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

router.post('/extract', aiLimiter, upload.single('print'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Arquivo "print" é obrigatório' });
  try {
    const { promo_id, dir } = ws.create();
    const ext = (req.file.mimetype.split('/')[1] || 'png').replace('jpeg', 'jpg');
    fs.writeFileSync(path.join(dir, `print.${ext}`), req.file.buffer);
    const { promotion, _meta } = await extract(req.file.buffer, req.file.mimetype);
    const normalized = normalize(promotion);
    const { warnings, normalized_promotion } = validate(normalized);
    _meta.validation_warnings = warnings;
    // _meta.agency_commission_detected is intentionally returned here: this response
    // goes only to the authenticated operator's browser, where it powers the "comissão
    // detectada, não será publicada" alert. It is NEVER customer-facing — the message
    // and image routes run stripInternal, which removes it from published output.
    return res.json({
      promo_id, promotion: { ...normalized_promotion, promo_id }, _meta,
      workspace: { promo_id, print_url: ws.publicUrl(promo_id, `print.${ext}`) }
    });
  } catch (err) {
    if (err.code === 'unavailable') return res.status(503).json({ error: `${err.publicMessage || 'Serviço de extração indisponível. Tente novamente.'}${err.detail ? ` (Detalhe técnico: ${err.detail})` : ''}` });
    if (err.code === 'unprocessable') return res.status(422).json({ error: 'Não foi possível ler o print. Preencha manualmente.' });
    return res.status(500).json({ error: err.message });
  }
});

router.post('/validate', (req, res) => {
  const { promotion } = req.body || {};
  if (!promotion) return res.status(400).json({ error: 'promotion é obrigatório' });
  return res.json(validate(normalize(promotion)));
});

router.post('/render-message', (req, res) => {
  const { promotion } = req.body || {};
  if (!promotion) return res.status(400).json({ error: 'promotion é obrigatório' });
  // Re-normaliza o payload editado pelo operador: campos vindos do formulário chegam como
  // strings/vazios; normalizar recomputa noites, parcela, display_availability, etc. antes de gerar.
  return res.json({ message_text: buildMessage(stripInternal(normalize(promotion))) });
});

router.post('/render-image', aiLimiter, async (req, res) => {
  const { promotion, background_choice } = req.body || {};
  if (!promotion || !UUID_RE.test(promotion.promo_id || '')) return res.status(400).json({ error: 'promotion.promo_id inválido' });
  try {
    const out = await renderImage(promotion.promo_id, stripInternal(normalize(promotion)), { backgroundUrl: background_choice || null });
    return res.json(out);
  } catch (err) {
    console.error('[PROMO-RENDER] Falha ao gerar arte:', err.message);
    return res.status(500).json({ error: 'Não foi possível gerar a arte da promoção. Tente novamente; se o erro persistir, consulte os logs do servidor.' });
  }
});

router.get('/backgrounds', async (req, res) => {
  const { destination, country, q, include_pexels } = req.query;
  // q = busca livre no Pexels (não precisa de destino); sem q, destination é obrigatório.
  if (!destination && !q) return res.status(400).json({ error: 'destination é obrigatório' });
  return res.json(await listBackgrounds(destination, country, {
    query: typeof q === 'string' ? q : undefined,
    includePexels: include_pexels === '1' || include_pexels === 'true'
  }));
});

router.get('/:promo_id/file/:name', (req, res) => {
  const target = ws.resolveFile(req.params.promo_id, req.params.name);
  if (!target || !fs.existsSync(target)) return res.status(404).json({ error: 'Arquivo não encontrado' });
  return res.sendFile(target);
});

module.exports = router;
