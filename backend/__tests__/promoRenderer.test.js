const fs = require('fs');
const path = require('path');
process.env.PROMO_OUTPUT_DIR = path.join(__dirname, '.tmp-promos-render');
const ws = require('../helpers/promoWorkspace');
const { renderImage, fillTemplate, backgroundCss } = require('../services/promoRenderer');

afterAll(() => { try { fs.rmSync(process.env.PROMO_OUTPUT_DIR, { recursive: true, force: true }); } catch (e) {} });

describe('backgroundCss', () => {
  test('returns none when no url', () => {
    expect(backgroundCss(null)).toBe('none');
  });
  test('passes http(s) urls through to the browser', () => {
    expect(backgroundCss('https://images.pexels.com/x.jpg')).toBe("url('https://images.pexels.com/x.jpg')");
  });
  test('inlines a local /static background as a data url', () => {
    const bgDir = path.join(__dirname, '..', 'static', 'promo-backgrounds');
    fs.mkdirSync(bgDir, { recursive: true });
    fs.writeFileSync(path.join(bgDir, 'rendertest.jpg'), Buffer.from([0xff, 0xd8, 0xff]));
    try {
      const css = backgroundCss('/static/promo-backgrounds/rendertest.jpg');
      expect(css).toMatch(/^url\('data:image\/jpeg;base64,/);
    } finally {
      fs.unlinkSync(path.join(bgDir, 'rendertest.jpg'));
    }
  });
  test('returns none for an unknown local file', () => {
    expect(backgroundCss('/static/promo-backgrounds/nope-missing.jpg')).toBe('none');
  });
});

const promo = {
  origin_city: 'Salvador', destination_city: 'Maceió', nights: 6, passengers: 2,
  display_availability: 'Agosto (sob consulta)', flight_type: 'Direto', airlines: ['GOL'],
  baggage: ['carry_on'], hotel_name: 'Hotel Praia Bonita', hotel_stars: 3,
  hotel_rating_value: 8.3, hotel_rating_text: 'Muito bom', meal_plan: 'Café da Manhã',
  installments: 10, installment_amount: 374.70, total_price: 3747, cta_text: 'Reserve agora',
  _meta: { agency_commission_detected: 227 }
};

test('fillTemplate resolves all tokens and renders core content', () => {
  const html = fillTemplate({ ...promo }, null);
  expect(html).not.toContain('{{');
  expect(html).toContain('MACEIÓ');
  expect(html).toContain('SAINDO DE SALVADOR');
  expect(html).toContain('R$ 374,70');
  expect(html).toContain('2 PESSOAS');
  expect(html).not.toContain('Valor por pessoa com base em 2 adultos em quarto duplo.');
});

test('fillTemplate renders per_person mode with POR PESSOA*, VALOR POR PESSOA* and footnote', () => {
  const html = fillTemplate({ ...promo, pricing_mode: 'per_person', total_price: 1873.5, installment_amount: 187.35 }, null);
  expect(html).not.toContain('{{');
  expect(html).toContain('card--per-person');
  expect(html).toContain('6 NOITES | AGOSTO (SOB CONSULTA) | POR PESSOA*');
  expect(html).toContain('VALOR POR PESSOA*');
  expect(html).toContain('R$ 187,35');
  expect(html).toContain('*Valor por pessoa com base em 2 adultos em quarto duplo.');
  expect(html).not.toContain('2 PESSOAS');
});

// fillTemplate only reads customer-facing fields (never _meta), so the commission
// cannot reach the HTML. The commission-stripping guarantee itself is covered by
// promoValidator's stripInternal tests; asserting it on rendered HTML is unreliable
// because the embedded base64 logo coincidentally contains arbitrary digit sequences.
test('fillTemplate ignores internal _meta fields entirely', () => {
  const withMeta = fillTemplate({ ...promo, _meta: { agency_commission_detected: 999888 } }, null);
  const withoutMeta = fillTemplate({ ...promo }, null);
  expect(withMeta).toBe(withoutMeta);
});

test('renders a PNG with fixed dimensions', async () => {
  const { promo_id } = ws.create();
  const { chromium } = require('playwright');
  const launch = jest.spyOn(chromium, 'launch');
  let out;
  try {
    out = await renderImage(promo_id, promo, { backgroundUrl: null });
    expect(launch.mock.calls[0][0].args).not.toContain('--single-process');
  } finally { launch.mockRestore(); }
  expect(out.image_width).toBe(1080);
  expect(out.image_height).toBe(1620);
  expect(fs.existsSync(ws.resolveFile(promo_id, 'promocao_final.png'))).toBe(true);
}, 60000);

test('per_person mode with multi-line destination keeps footnote inside the white card', async () => {
  const fozPromo = {
    origin_city: 'Salvador',
    destination_city: 'Foz do Iguaçu',
    nights: 7,
    passengers: 2,
    display_availability: 'Fevereiro (Resta apenas 1)',
    flight_type: 'Com paradas',
    airlines: ['GOL'],
    baggage: ['carry_on'],
    hotel_name: 'Hotel Seibt',
    hotel_stars: 3,
    hotel_rating_value: 8.2,
    hotel_rating_text: 'Muito bom',
    meal_plan: 'Café da Manhã',
    installments: 10,
    installment_amount: 314.0,
    total_price: 3140,
    pricing_mode: 'per_person',
    cta_text: 'Reserve agora'
  };
  const { promo_id } = ws.create();
  const out = await renderImage(promo_id, fozPromo, { backgroundUrl: null });
  expect(out.image_width).toBe(1080);
  expect(out.image_height).toBe(1620);
  expect(fs.existsSync(ws.resolveFile(promo_id, 'promocao_final.png'))).toBe(true);

  const html = fillTemplate(fozPromo, null);
  const { chromium } = require('playwright');
  const launchOptions = { headless: true, args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu'] };
  if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH) launchOptions.executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  const browser = await chromium.launch(launchOptions);
  try {
    const page = await browser.newPage({ viewport: { width: 1080, height: 1620 }, deviceScaleFactor: 1 });
    await page.setContent(html, { waitUntil: 'networkidle' });
    await page.evaluate(() => {
      const el = document.querySelector('.dest');
      if (el) {
        let size = 118;
        el.style.fontSize = size + 'px';
        while (size > 46 && !(el.scrollWidth <= el.clientWidth && el.offsetHeight <= 360)) {
          size -= 2;
          el.style.fontSize = size + 'px';
        }
      }
      const card = document.querySelector('.card');
      const overflows = () => card.scrollHeight > card.clientHeight;
      const lines = Array.from(card.querySelectorAll('.line'));
      let pad = lines.length ? (parseFloat(getComputedStyle(lines[0]).paddingTop) || 22) : 22;
      while (overflows() && pad > 10) {
        pad = Math.max(10, pad - 2);
        lines.forEach(l => { l.style.paddingTop = pad + 'px'; l.style.paddingBottom = pad + 'px'; });
      }
    });
    const bounds = await page.evaluate(() => {
      const card = document.querySelector('.card').getBoundingClientRect();
      const foot = document.querySelector('.footnote').getBoundingClientRect();
      return { cardBottom: card.bottom, footBottom: foot.bottom, scrollH: document.querySelector('.card').scrollHeight, clientH: document.querySelector('.card').clientHeight };
    });
    expect(bounds.scrollH).toBeLessThanOrEqual(bounds.clientH);
    expect(bounds.footBottom).toBeLessThanOrEqual(bounds.cardBottom);
  } finally {
    await browser.close();
  }
}, 60000);
