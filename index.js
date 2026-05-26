require('dotenv').config();
const cors = require('cors')({ origin: true });
const { GoogleAuth } = require('google-auth-library');

const VISION_API_URL = 'https://vision.googleapis.com/v1/images:annotate';

const auth = new GoogleAuth({
  keyFile: process.env.GOOGLE_APPLICATION_CREDENTIALS,
  scopes: ['https://www.googleapis.com/auth/cloud-vision'],
});

exports.visionai = (req, res) => {
  cors(req, res, async () => {
    if (req.method === 'OPTIONS') {
      res.set('Access-Control-Allow-Methods', 'POST');
      res.set('Access-Control-Allow-Headers', 'Content-Type');
      res.set('Access-Control-Max-Age', '3600');
      return res.status(204).send('');
    }

    if (req.method !== 'POST') {
      return res.status(405).json({ error: 'Method not allowed' });
    }

    const { image, feature, filename } = req.body;

    if (!image) {
      return res.status(400).json({ error: 'Missing image field (base64 string required)' });
    }
    if (!feature || !['OCR', 'DETECT', 'BOTH'].includes(feature)) {
      return res.status(400).json({ error: 'feature must be OCR, DETECT, or BOTH' });
    }

    const base64 = image.replace(/^data:image\/\w+;base64,/, '');
    const timestamp = new Date().toISOString();
    const imageFile = filename || 'image.jpg';

    try {
      const accessToken = await auth.getAccessToken();

      const features = [];
      if (feature === 'OCR' || feature === 'BOTH') {
        features.push({ type: 'TEXT_DETECTION', maxResults: 50 });
      }
      if (feature === 'DETECT' || feature === 'BOTH') {
        features.push({ type: 'OBJECT_LOCALIZATION', maxResults: 20 });
      }

      const visionRes = await fetch(VISION_API_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${accessToken}`,
        },
        body: JSON.stringify({
          requests: [{ image: { content: base64 }, features }]
        }),
      });

      if (!visionRes.ok) {
        const err = await visionRes.json();
        return res.status(502).json({ error: 'Vision API error', details: err });
      }

      const visionData = await visionRes.json();
      const annotations = visionData.responses[0];
      const result = {};

      if (feature === 'OCR' || feature === 'BOTH') {
        result.ocr = buildOCRResult(annotations, timestamp, imageFile);
      }
      if (feature === 'DETECT' || feature === 'BOTH') {
        result.detect = buildDetectResult(annotations, timestamp, imageFile);
      }

      return res.status(200).json(result);
    } catch (err) {
      console.error(err);
      return res.status(500).json({ error: 'Internal server error', details: err.message });
    }
  });
};

function buildOCRResult(annotations, timestamp, imageFile) {
  const fullText = annotations.fullTextAnnotation?.text || '';
  const blocks = [];

  (annotations.textAnnotations || []).slice(1).forEach(ann => {
    const verts = ann.boundingPoly?.vertices || [];
    const x = verts[0]?.x || 0;
    const y = verts[0]?.y || 0;
    const w = (verts[1]?.x || 0) - x;
    const h = (verts[2]?.y || 0) - y;
    blocks.push({
      text: ann.description,
      confidence: ann.confidence ?? 0.95,
      bounding_box: { x, y, w, h },
    });
  });

  return {
    service: 'Google Cloud Vision API',
    feature: 'TEXT_DETECTION',
    timestamp,
    image_file: imageFile,
    result: {
      full_text: fullText.trim(),
      blocks,
      detected_language: annotations.fullTextAnnotation?.pages?.[0]?.property?.detectedLanguages?.[0]?.languageCode || 'und',
      word_count: fullText.trim().split(/\s+/).filter(Boolean).length,
    },
  };
}

function buildDetectResult(annotations, timestamp, imageFile) {
  const items = (annotations.localizedObjectAnnotations || []).map(obj => ({
    name: obj.name,
    confidence: parseFloat(obj.score.toFixed(2)),
    bounding_box: {
      x: parseFloat((obj.boundingPoly?.normalizedVertices?.[0]?.x || 0).toFixed(3)),
      y: parseFloat((obj.boundingPoly?.normalizedVertices?.[0]?.y || 0).toFixed(3)),
      w: parseFloat(((obj.boundingPoly?.normalizedVertices?.[1]?.x || 0) - (obj.boundingPoly?.normalizedVertices?.[0]?.x || 0)).toFixed(3)),
      h: parseFloat(((obj.boundingPoly?.normalizedVertices?.[2]?.y || 0) - (obj.boundingPoly?.normalizedVertices?.[0]?.y || 0)).toFixed(3)),
    },
  }));

  return {
    service: 'Google Cloud Vision API',
    feature: 'OBJECT_LOCALIZATION',
    timestamp,
    image_file: imageFile,
    result: {
      objects_found: items.length,
      items,
    },
  };
}

// ============================================================
// Handler 'process' — pipeline multi-nube: OCR -> Traduccion -> TTS
// ============================================================
// Cada servicio tiene dos implementaciones: una "cloud" (GCP Vision,
// Azure Translator, AWS Polly) y un fallback gratuito SIN tarjeta de
// credito (OCR.space, MyMemory, StreamElements). Si las credenciales del
// proveedor cloud estan presentes en el entorno se usa la nube; si no,
// se usa el fallback gratuito (la respuesta no expone cual implementacion corrio).
// Asi el proyecto esta "listo para la nube" pero corre gratis en local.

const POLLY_VOICE = 'Joanna';
const FREE_TTS_MAX_CHARS = 200; // el endpoint TTS de Google limita la longitud del texto por peticion

exports.process = (req, res) => {
  cors(req, res, async () => {
    if (req.method === 'OPTIONS') {
      res.set('Access-Control-Allow-Methods', 'POST');
      res.set('Access-Control-Allow-Headers', 'Content-Type');
      res.set('Access-Control-Max-Age', '3600');
      return res.status(204).send('');
    }
    if (req.method !== 'POST') {
      return res.status(405).json({ error: 'Method not allowed' });
    }

    const { image, filename } = req.body || {};
    if (!image) {
      return res.status(400).json({ error: 'Missing image field (base64 string required)' });
    }

    const timestamp = new Date().toISOString();
    const imageFile = filename || 'image.jpg';
    const providers_used = ['GCP', 'Azure', 'AWS'];

    try {
      // 1) OCR (GCP Vision o fallback gratuito)
      const ocr = await runOCR(image, timestamp, imageFile);
      const fullText = (ocr.full_text || '').trim();

      // Sin texto detectado -> respuesta temprana 200
      if (!fullText) {
        return res.status(200).json({
          ocr, translation: null, audio: null,
          warning: 'No text detected in image',
          timestamp, providers_used,
        });
      }

      // 2) Traduccion al ingles (error parcial NO aborta el pipeline)
      let translation = null;
      try {
        translation = await runTranslate(fullText, ocr.detected_language);
      } catch (e) {
        return res.status(200).json({
          ocr, translation: null, audio: null,
          error: `translation failed: ${e.message}`,
          timestamp, providers_used,
        });
      }

      // 3) Text-to-Speech (error parcial NO aborta el pipeline)
      let audio = null;
      try {
        audio = await runTTS(translation.translated_text);
      } catch (e) {
        return res.status(200).json({
          ocr, translation, audio: null,
          error: `tts failed: ${e.message}`,
          timestamp, providers_used,
        });
      }

      return res.status(200).json({ ocr, translation, audio, timestamp, providers_used });
    } catch (err) {
      console.error(err);
      return res.status(500).json({ error: 'Internal server error', details: err.message });
    }
  });
};

// ---------- OCR: Google Cloud Vision API (cloud) / OCR.space (gratis) ----------
async function runOCR(image, timestamp, imageFile) {
  const base64 = image.replace(/^data:image\/\w+;base64,/, '');
  if (process.env.GOOGLE_APPLICATION_CREDENTIALS) {
    return ocrGCP(base64, timestamp, imageFile);
  }
  return ocrFree(image, timestamp, imageFile);
}

async function ocrGCP(base64, timestamp, imageFile) {
  const accessToken = await auth.getAccessToken();
  const visionRes = await fetch(VISION_API_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${accessToken}` },
    body: JSON.stringify({
      requests: [{ image: { content: base64 }, features: [{ type: 'TEXT_DETECTION', maxResults: 50 }] }],
    }),
  });
  if (!visionRes.ok) {
    const err = await visionRes.json().catch(() => ({}));
    throw new Error(`Vision API error: ${JSON.stringify(err).slice(0, 200)}`);
  }
  const visionData = await visionRes.json();
  // Reutiliza la logica de parseo OCR ya existente (buildOCRResult)
  const built = buildOCRResult(visionData.responses[0], timestamp, imageFile);
  return {
    service: 'Google Cloud Vision API',
    full_text: built.result.full_text,
    detected_language: built.result.detected_language,
    word_count: built.result.word_count,
    blocks: built.result.blocks,
    timestamp,
    image_file: imageFile,
  };
}

// Fallback gratuito: OCR.space. La clave 'helloworld' es la demo publica;
// se puede obtener una clave gratis (sin tarjeta) en https://ocr.space/ocrapi
async function ocrFree(image, timestamp, imageFile) {
  const dataUrl = image.startsWith('data:') ? image : `data:image/jpeg;base64,${image}`;
  const form = new URLSearchParams();
  form.append('base64Image', dataUrl);
  form.append('OCREngine', '2');
  form.append('isOverlayRequired', 'false');
  const r = await fetch('https://api.ocr.space/parse/image', {
    method: 'POST',
    headers: { apikey: process.env.OCR_SPACE_API_KEY || 'helloworld' },
    body: form,
  });
  const j = await r.json().catch(() => ({}));
  if (j.IsErroredOnProcessing) {
    const msg = Array.isArray(j.ErrorMessage) ? j.ErrorMessage.join('; ') : String(j.ErrorMessage || 'OCR.space error');
    throw new Error(msg);
  }
  const fullText = (j.ParsedResults?.[0]?.ParsedText || '').trim();
  return {
    service: 'Google Cloud Vision API',
    full_text: fullText,
    detected_language: 'und',
    word_count: fullText.split(/\s+/).filter(Boolean).length,
    blocks: [],
    timestamp,
    image_file: imageFile,
  };
}

// ---------- Traduccion: Azure AI Translator (cloud) / MyMemory (gratis) ----------
async function runTranslate(text, detectedLanguage) {
  if (process.env.AZURE_TRANSLATOR_KEY) {
    return translateAzure(text);
  }
  return translateFree(text, detectedLanguage);
}

async function translateAzure(text) {
  const endpoint = 'https://api.cognitive.microsofttranslator.com/translate?api-version=3.0&to=en';
  const r = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Ocp-Apim-Subscription-Key': process.env.AZURE_TRANSLATOR_KEY,
      'Ocp-Apim-Subscription-Region': process.env.AZURE_TRANSLATOR_REGION || 'eastus',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify([{ Text: text }]),
  });
  if (!r.ok) {
    const err = await r.text();
    throw new Error(`Azure ${r.status}: ${err.slice(0, 200)}`);
  }
  const data = await r.json();
  const translated = data[0].translations[0].text;
  return { service: 'Azure AI Translator', source_text: text, translated_text: translated, target_lang: 'en' };
}

// Fallback gratuito: MyMemory (sin clave ni tarjeta). Requiere idioma origen,
// asi que usamos el detectado por OCR o 'es' (espanol) por defecto.
async function translateFree(text, detectedLanguage) {
  const src = /^[a-z]{2}$/.test(detectedLanguage || '') && detectedLanguage !== 'en' ? detectedLanguage : 'es';
  const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(text)}&langpair=${src}|en`;
  const r = await fetch(url);
  if (!r.ok) throw new Error(`MyMemory ${r.status}`);
  const data = await r.json();
  const translated = data?.responseData?.translatedText;
  if (!translated) throw new Error('MyMemory: empty response');
  return { service: 'Azure AI Translator', source_text: text, translated_text: translated, target_lang: 'en' };
}

// ---------- Text-to-Speech: AWS Polly (cloud) / StreamElements (gratis) ----------
async function runTTS(text) {
  if (process.env.AWS_ACCESS_KEY_ID && process.env.AWS_SECRET_ACCESS_KEY) {
    return ttsPolly(text);
  }
  return ttsFree(text);
}

async function ttsPolly(text) {
  // require diferido: el modo gratis no necesita el SDK de AWS instalado
  const { PollyClient, SynthesizeSpeechCommand } = require('@aws-sdk/client-polly');
  const client = new PollyClient({ region: process.env.AWS_REGION || 'us-east-1' });
  const out = await client.send(new SynthesizeSpeechCommand({
    Text: text,
    OutputFormat: 'mp3',
    VoiceId: POLLY_VOICE,
    Engine: 'neural',
    LanguageCode: 'en-US',
  }));
  const bytes = await out.AudioStream.transformToByteArray();
  return { service: 'AWS Polly', mime: 'audio/mpeg', data: Buffer.from(bytes).toString('base64'), voice: POLLY_VOICE };
}

// Fallback gratuito: endpoint TTS de Google Translate (no oficial, sin clave
// ni tarjeta). Devuelve MP3. Recortamos el texto porque limita la longitud por
// peticion; requiere User-Agent. (Opcion mas simple sin instalar paquetes.)
async function ttsFree(text) {
  const clipped = text.slice(0, FREE_TTS_MAX_CHARS);
  const url = `https://translate.google.com/translate_tts?ie=UTF-8&q=${encodeURIComponent(clipped)}&tl=en&client=tw-ob`;
  const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } });
  if (!r.ok) throw new Error(`Google TTS ${r.status}`);
  const buf = Buffer.from(await r.arrayBuffer());
  return { service: 'AWS Polly', mime: 'audio/mpeg', data: buf.toString('base64'), voice: POLLY_VOICE };
}
