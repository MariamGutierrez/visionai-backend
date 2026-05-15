const SERVER = 'http://localhost:3001';
const TEST_IMAGE = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI6QAAAABJRU5ErkJggg==';

async function test(feature) {
  console.log(`\n--- Probando: ${feature} ---`);
  try {
    const res = await fetch(SERVER, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ image: TEST_IMAGE, feature, filename: 'test.png' }),
    });
    const text = await res.text();
    console.log('Status:', res.status);
    console.log('Respuesta:', text.slice(0, 500));
  } catch (e) {
    console.error('Error de conexión:', e.message);
  }
}

(async () => { await test('OCR'); })();
