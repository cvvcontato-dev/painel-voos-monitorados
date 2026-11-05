const rateLimit = require('express-rate-limit');

const isTest = () => process.env.NODE_ENV === 'test';

// Limiter para rotas que acionam Inteligência Artificial (Gemini / OCR)
const aiLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minuto
  max: 20, // 20 chamadas por minuto por IP
  standardHeaders: true,
  legacyHeaders: false,
  skip: isTest,
  handler: (req, res) => res.status(429).json({
    error: 'Limite de requisições de IA atingido. Por favor, aguarde alguns instantes.'
  })
});

// Limiter para upload de arquivos (Vouchers, Pacotes, Comprovantes)
const uploadLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minuto
  max: 30, // 30 uploads por minuto por IP
  standardHeaders: true,
  legacyHeaders: false,
  skip: isTest,
  handler: (req, res) => res.status(429).json({
    error: 'Muitos uploads em sequência. Por favor, aguarde um momento.'
  })
});

// Limiter para renderização de PDF/PNG via Playwright (alto consumo de CPU/memória)
const exportLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minuto
  max: 15, // 15 exportações por minuto
  standardHeaders: true,
  legacyHeaders: false,
  skip: isTest,
  handler: (req, res) => res.status(429).json({
    error: 'Muitas exportações solicitadas simultaneamente. Aguarde alguns segundos.'
  })
});

// Limiter para rotas públicas acessadas por clientes (Itinerário, Pacote, Shortlinks)
const publicLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minuto
  max: 60, // 60 acessos por minuto por IP
  standardHeaders: true,
  legacyHeaders: false,
  skip: isTest,
  handler: (req, res) => res.status(429).send('Muitas requisições. Por favor, aguarde um momento.')
});

module.exports = {
  aiLimiter,
  uploadLimiter,
  exportLimiter,
  publicLimiter
};
