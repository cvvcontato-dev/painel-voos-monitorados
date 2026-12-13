const express = require('express');
const router = express.Router();
const db = require('../database');
const { processFlight, startPriceCheck, getPriceCheckStatus } = require('../services/scheduler');
const { sendEmail, sendTelegram } = require('../services/notifier');

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const VALID_STATUSES = ['ativo', 'encerrado', 'passagem comprada'];

// Get all flights
router.get('/', (req, res) => {
    db.all('SELECT * FROM flights ORDER BY posicao ASC, id DESC', [], (err, rows) => {
        if (err) {
            return res.status(500).json({ error: err.message });
        }
        res.json(rows);
    });
});

// Responde imediatamente; a fila continua no servidor mesmo ao fechar a aba.
router.get('/check-all/status', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json(getPriceCheckStatus());
});
router.post('/check-all', (req, res) => {
    try { res.status(202).json(startPriceCheck().status); }
    catch (error) { res.status(error.code === 'PRICE_CHECK_BUSY' ? 409 : 500).json({ error: error.message }); }
});

// Bulk check/uncheck all flights
router.put('/bulk-check', (req, res) => {
    const { check_diario } = req.body;
    const isCheckDiario = check_diario ? 1 : 0;

    db.run('UPDATE flights SET check_diario = ?', [isCheckDiario], function(err) {
        if (err) {
            return res.status(500).json({ error: err.message });
        }
        res.json({ message: `Updated all flights check status to ${isCheckDiario}`, changes: this.changes });
    });
});

// Bulk reorder flights manually
router.put('/reorder', (req, res) => {
    const { ids } = req.body; // Array of IDs in the desired order
    if (!Array.isArray(ids)) {
        return res.status(400).json({ error: 'Invalid ids array' });
    }

    db.serialize(() => {
        const stmt = db.prepare('UPDATE flights SET posicao = ? WHERE id = ?');
        ids.forEach((id, index) => {
            stmt.run(index, id);
        });
        stmt.finalize((err) => {
            if (err) {
                return res.status(500).json({ error: err.message });
            }
            res.json({ message: 'Reordered successfully' });
        });
    });
});

// Get a single flight
router.get('/:id', (req, res) => {
    const { id } = req.params;
    db.get('SELECT * FROM flights WHERE id = ?', [id], (err, row) => {
        if (err) {
            return res.status(500).json({ error: err.message });
        }
        if (!row) {
            return res.status(404).json({ error: 'Flight not found' });
        }
        res.json(row);
    });
});

// Create a flight
router.post('/', (req, res) => {
    const { cliente, mes_viagem, prioridade, preco_esperado, check_diario, link_voo,
            quantidade_pax, posicao, email_cliente, telegram_chat_id, status } = req.body;

    if (!cliente || !mes_viagem || !prioridade || preco_esperado == null || !link_voo) {
        return res.status(400).json({ error: 'Missing required fields' });
    }

    // Validation
    if (email_cliente && !EMAIL_REGEX.test(email_cliente)) {
        return res.status(400).json({ error: 'Formato de e-mail inválido' });
    }
    if (status && !VALID_STATUSES.includes(status)) {
        return res.status(400).json({ error: 'Status inválido. Use: ativo, encerrado ou passagem comprada' });
    }
    if (parseFloat(preco_esperado) <= 0) {
        return res.status(400).json({ error: 'Preço esperado deve ser positivo' });
    }

    const isCheckDiario = check_diario ? 1 : 0;
    const paxQty = quantidade_pax != null ? parseInt(quantidade_pax, 10) : 1;
    const pos = posicao != null ? parseInt(posicao, 10) : 0;
    const flightStatus = status || 'ativo';

    const sql = `INSERT INTO flights (cliente, mes_viagem, prioridade, preco_esperado, check_diario, link_voo,
                 quantidade_pax, posicao, email_cliente, telegram_chat_id, status)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
    const params = [cliente, mes_viagem, prioridade, preco_esperado, isCheckDiario, link_voo,
                    paxQty, pos, email_cliente || null, telegram_chat_id || null, flightStatus];

    db.run(sql, params, function(err) {
        if (err) {
            if (err.message.includes('UNIQUE constraint failed')) {
                return res.status(409).json({ error: 'Link already exists' });
            }
            return res.status(500).json({ error: err.message });
        }
        // Return the full created row
        db.get('SELECT * FROM flights WHERE id = ?', [this.lastID], (err, row) => {
            if (err) return res.status(500).json({ error: err.message });
            res.status(201).json(row);
        });
    });
});

// Update a flight
router.put('/:id', (req, res) => {
    const { id } = req.params;
    const { cliente, mes_viagem, prioridade, preco_esperado, check_diario, link_voo,
            quantidade_pax, posicao, email_cliente, telegram_chat_id, status } = req.body;

    // Validation
    if (email_cliente !== undefined && email_cliente !== null && email_cliente !== '' && !EMAIL_REGEX.test(email_cliente)) {
        return res.status(400).json({ error: 'Formato de e-mail inválido' });
    }
    if (status !== undefined && status !== null && !VALID_STATUSES.includes(status)) {
        return res.status(400).json({ error: 'Status inválido. Use: ativo, encerrado ou passagem comprada' });
    }
    if (preco_esperado !== undefined && preco_esperado !== null && parseFloat(preco_esperado) <= 0) {
        return res.status(400).json({ error: 'Preço esperado deve ser positivo' });
    }

    const isCheckDiario = check_diario !== undefined ? (check_diario ? 1 : 0) : null;
    const paxQty = quantidade_pax !== undefined ? parseInt(quantidade_pax, 10) : null;
    const pos = posicao !== undefined ? parseInt(posicao, 10) : null;

    const sql = `UPDATE flights
                 SET cliente = COALESCE(?, cliente),
                     mes_viagem = COALESCE(?, mes_viagem),
                     prioridade = COALESCE(?, prioridade),
                     preco_esperado = COALESCE(?, preco_esperado),
                     check_diario = COALESCE(?, check_diario, check_diario),
                     link_voo = COALESCE(?, link_voo),
                     quantidade_pax = COALESCE(?, quantidade_pax),
                     posicao = COALESCE(?, posicao),
                     email_cliente = ?,
                     telegram_chat_id = ?,
                     status = COALESCE(?, status),
                     preco_compra = ?,
                     comprado_em = ?
                 WHERE id = ?`;

    // For email and telegram: if they were provided in the body (even as empty string),
    // pass the value (or null to clear). If not provided, keep the existing value.
    const emailValue = email_cliente !== undefined ? (email_cliente || null) : undefined;
    const telegramValue = telegram_chat_id !== undefined ? (telegram_chat_id || null) : undefined;

    // We need to handle the "keep existing" case by first fetching the current row
    db.get('SELECT email_cliente, telegram_chat_id, status, preco_atual, preco_compra, comprado_em FROM flights WHERE id = ?', [id], (err, existing) => {
        if (err) return res.status(500).json({ error: err.message });
        if (!existing) return res.status(404).json({ error: 'Flight not found' });

        const finalEmail = emailValue !== undefined ? emailValue : existing.email_cliente;
        const finalTelegram = telegramValue !== undefined ? telegramValue : existing.telegram_chat_id;

        // Congela o preco no momento em que o voo passa a "passagem comprada" e
        // limpa quando ele deixa esse status, para a economia refletir a compra.
        const virouComprado = status === 'passagem comprada' && existing.status !== 'passagem comprada';
        const deixouComprado = status !== undefined && status !== null
            && status !== 'passagem comprada' && existing.status === 'passagem comprada';

        let precoCompra = existing.preco_compra;
        let compradoEm = existing.comprado_em;
        if (virouComprado) {
            precoCompra = existing.preco_atual;
            compradoEm = new Date().toISOString().slice(0, 19).replace('T', ' ');
        } else if (deixouComprado) {
            precoCompra = null;
            compradoEm = null;
        }

        const params = [cliente, mes_viagem, prioridade, preco_esperado, isCheckDiario, link_voo,
                        paxQty, pos, finalEmail, finalTelegram, status, precoCompra, compradoEm, id];

        db.run(sql, params, function(err) {
            if (err) {
                if (err.message.includes('UNIQUE constraint failed')) {
                    return res.status(409).json({ error: 'Link already exists' });
                }
                return res.status(500).json({ error: err.message });
            }
            if (this.changes === 0) {
                return res.status(404).json({ error: 'Flight not found' });
            }
            // Return updated flight
            db.get('SELECT * FROM flights WHERE id = ?', [id], (err, row) => {
                if (err) return res.status(500).json({ error: err.message });
                res.json(row);
            });
        });
    });
});

// Delete a flight
router.delete('/:id', (req, res) => {
    const { id } = req.params;
    db.run('DELETE FROM flights WHERE id = ?', [id], function(err) {
        if (err) {
            return res.status(500).json({ error: err.message });
        }
        if (this.changes === 0) {
            return res.status(404).json({ error: 'Flight not found' });
        }
        res.json({ message: 'Flight deleted successfully' });
    });
});

// Check Now (manual immediate verification)
router.post('/:id/check-now', async (req, res) => {
    const { id } = req.params;

    try {
        const flight = await new Promise((resolve, reject) => {
            db.get('SELECT * FROM flights WHERE id = ?', [id], (err, row) => {
                if (err) reject(err);
                else resolve(row);
            });
        });

        if (!flight) {
            return res.status(404).json({ sucesso: false, preco_encontrado: null, bloqueado: false, alerta_disparado: false, erro: 'Voo não encontrado' });
        }

        const result = await processFlight(flight);

        if (result.status === 'ignorado') return res.status(409).json({ error: 'Este voo não está ativo.' });

        if (result.status === 'bloqueado') {
            return res.json({ sucesso: false, preco_encontrado: null, bloqueado: true, alerta_disparado: false, erro: null });
        }

        if (result.status === 'falha') {
            return res.json({ sucesso: false, preco_encontrado: null, bloqueado: false, alerta_disparado: false, erro: result.motivo || 'Não foi possível obter o preço' });
        }

        // Get the updated flight data
        const updatedFlight = await new Promise((resolve, reject) => {
            db.get('SELECT * FROM flights WHERE id = ?', [id], (err, row) => {
                if (err) reject(err);
                else resolve(row);
            });
        });

        return res.json({
            sucesso: true,
            preco_encontrado: result.preco,
            bloqueado: false,
            alerta_disparado: result.alertaDisparado || false,
            erro: null,
            flight: updatedFlight
        });
    } catch (error) {
        if (error.code === 'PRICE_CHECK_BUSY') return res.status(409).json({ error: error.message });
        console.error(`[CHECK-NOW] Erro no voo #${id}:`, error.message);
        return res.status(500).json({ sucesso: false, preco_encontrado: null, bloqueado: false, alerta_disparado: false, erro: error.message });
    }
});

// Register a price observed manually (clears failures and updates history without alerting)
router.post('/:id/manual-price', async (req, res) => {
    const { id } = req.params;
    const preco = Number(req.body?.preco);

    if (!Number.isFinite(preco) || preco <= 0) {
        return res.status(400).json({ error: 'Preço inválido. Informe um valor maior que zero.' });
    }

    try {
        const flight = await new Promise((resolve, reject) => {
            db.get('SELECT * FROM flights WHERE id = ?', [id], (err, row) => {
                if (err) reject(err);
                else resolve(row);
            });
        });

        if (!flight) {
            return res.status(404).json({ error: 'Voo não encontrado' });
        }

        await new Promise((resolve, reject) => {
            db.run(
                `UPDATE flights
                    SET preco_atual = ?,
                        ultima_verificacao = datetime('now'),
                        falhas_consecutivas = 0,
                        ultima_falha = NULL,
                        ultimo_erro = NULL
                  WHERE id = ?`,
                [preco, id],
                (err) => err ? reject(err) : resolve()
            );
        });

        await new Promise((resolve, reject) => {
            db.run(
                'INSERT INTO flight_price_history (flight_id, preco) VALUES (?, ?)',
                [id, preco],
                (err) => err ? reject(err) : resolve()
            );
        });

        const updatedFlight = await new Promise((resolve, reject) => {
            db.get('SELECT * FROM flights WHERE id = ?', [id], (err, row) => {
                if (err) reject(err);
                else resolve(row);
            });
        });

        return res.json(updatedFlight);
    } catch (error) {
        console.error(`[MANUAL-PRICE] Erro no voo #${id}:`, error.message);
        return res.status(500).json({ error: error.message });
    }
});

// Test notification — sends a fake alert through both channels to validate
// SMTP/Telegram setup without waiting for a real price drop.
// Ignores `alerta_enviado` and uses preco_esperado * 0.9 as a stand-in price
// when the flight has no scraped price yet.
router.post('/:id/test-notification', async (req, res) => {
    const { id } = req.params;

    try {
        const flight = await new Promise((resolve, reject) => {
            db.get('SELECT * FROM flights WHERE id = ?', [id], (err, row) => {
                if (err) reject(err); else resolve(row);
            });
        });

        if (!flight) {
            return res.status(404).json({ error: 'Voo não encontrado' });
        }

        // Build a "what an alert would look like" payload
        const testFlight = {
            ...flight,
            preco_atual: flight.preco_atual && flight.preco_atual <= flight.preco_esperado
                ? flight.preco_atual
                : Math.round(flight.preco_esperado * 0.9 * 100) / 100,
        };

        const envCheck = {
            EMAIL_USER:         !!process.env.EMAIL_USER,
            EMAIL_PASS:         !!process.env.EMAIL_PASS,
            TELEGRAM_BOT_TOKEN: !!process.env.TELEGRAM_BOT_TOKEN,
        };

        const results = { email: null, telegram: null, env: envCheck };

        if (flight.email_cliente) {
            results.email = await sendEmail(flight.email_cliente, testFlight, { isTest: true });
        } else {
            results.email = { sucesso: false, erro: 'Nenhum e-mail configurado para este voo' };
        }

        if (flight.telegram_chat_id) {
            results.telegram = await sendTelegram(flight.telegram_chat_id, testFlight, { isTest: true });
        } else {
            results.telegram = { sucesso: false, erro: 'Nenhum chat_id Telegram configurado para este voo' };
        }

        return res.json(results);
    } catch (error) {
        console.error(`[TEST-NOTIF] Erro no voo #${id}:`, error.message);
        return res.status(500).json({ error: error.message });
    }
});

// Price History — janela em dias (default 60), ordem cronológica (ASC) para o gráfico.
router.get('/:id/history', (req, res) => {
    const { id } = req.params;
    const parsed = parseInt(req.query.days, 10);
    const days = Number.isFinite(parsed) ? Math.min(Math.max(parsed, 1), 365) : 60;

    db.all(
        `SELECT preco, verificado_em FROM flight_price_history
         WHERE flight_id = ? AND verificado_em >= datetime('now', ?)
         ORDER BY verificado_em ASC`,
        [id, `-${days} days`],
        (err, rows) => {
            if (err) return res.status(500).json({ error: err.message });
            res.json(rows || []);
        }
    );
});

// Estatisticas de preco do periodo — base para sugerir um alvo realista.
router.get('/:id/price-stats', (req, res) => {
    const { id } = req.params;
    const parsed = parseInt(req.query.days, 10);
    const days = Number.isFinite(parsed) ? Math.min(Math.max(parsed, 1), 365) : 60;

    db.all(
        `SELECT preco FROM flight_price_history
         WHERE flight_id = ? AND verificado_em >= datetime('now', ?)
         ORDER BY preco ASC`,
        [id, `-${days} days`],
        (err, rows) => {
            if (err) return res.status(500).json({ error: err.message });

            const precos = (rows || []).map(r => Number(r.preco)).filter(Number.isFinite);
            if (precos.length === 0) {
                return res.json({ dias: days, amostras: 0 });
            }

            // Percentil sobre a lista ja ordenada, com interpolacao linear.
            const percentil = (p) => {
                const idx = (precos.length - 1) * p;
                const lo = Math.floor(idx), hi = Math.ceil(idx);
                return lo === hi ? precos[lo] : precos[lo] + (precos[hi] - precos[lo]) * (idx - lo);
            };

            const min = precos[0];
            const max = precos[precos.length - 1];
            const media = precos.reduce((a, b) => a + b, 0) / precos.length;
            const p25 = percentil(0.25);

            // Alvo sugerido: o percentil 25 arredondado para a dezena mais proxima.
            // E um preco que de fato ocorreu no quarto mais barato do periodo, entao
            // e agressivo o bastante para valer a pena e realista o bastante para disparar.
            const sugerido = Math.round(p25 / 10) * 10;

            res.json({
                dias: days,
                amostras: precos.length,
                min, max, media,
                mediana: percentil(0.5),
                p25,
                sugerido
            });
        }
    );
});

module.exports = router;
