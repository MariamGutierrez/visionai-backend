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
