# VisionAI Backend — Pipeline Multi-Nube (OCR → Traducción → Voz)

Backend Node.js (Google Cloud Function) que cumple los tres requerimientos
de la guía de laboratorio en un solo programa:

1. **Tomar una imagen y extraer todo el texto** → OCR.
2. **Traducir al inglés el texto encontrado** → Translation.
3. **Reproducir en voz el texto en inglés** → Text-to-Speech.

Cada servicio se ejecuta en un **proveedor diferente**.

## Arquitectura multi-nube

```
                          ┌──────────────────────────┐
                          │   Frontend (index.html)  │
                          │  - sube imagen (base64)  │
                          │  - reproduce el audio    │
                          └────────────┬─────────────┘
                                       │ POST /  { image, filename }
                                       ▼
                          ┌──────────────────────────┐
                          │   Backend  exports.process│
                          │   (Google Cloud Function) │
                          └────────────┬─────────────┘
                                       │  pipeline secuencial
            ┌──────────────────────────┼──────────────────────────┐
            ▼ (1)                       ▼ (2)                       ▼ (3)
   ┌─────────────────┐        ┌──────────────────┐       ┌──────────────────┐
   │   GCP Vision    │        │ Azure AI         │       │   AWS Polly      │
   │   TEXT_DETECTION│  ───▶  │ Translator       │ ───▶  │   SynthesizeSpeech│
   │   → full_text   │        │ → translated_text│       │   → audio mp3     │
   └─────────────────┘        └──────────────────┘       └──────────────────┘
        Google Cloud               Microsoft Azure              Amazon AWS

   Orden: OCR (GCP) → Traducción a inglés (Azure) → Voz en inglés (AWS)
```

### Modo de ejecución: cloud y fallback gratuito

El backend está **listo para la nube** pero puede correr **gratis y sin tarjeta**
durante el desarrollo. Para cada servicio existen dos implementaciones y la
selección es **automática** según las credenciales presentes en el entorno:

| Servicio | Proveedor cloud (si hay credenciales) | Fallback gratuito (sin tarjeta) |
|----------|----------------------------------------|---------------------------------|
| OCR      | Google Cloud Vision API                | OCR.space                       |
| Traducción | Azure AI Translator                  | MyMemory                        |
| Voz      | AWS Polly (voz neural *Joanna*)        | Google Translate TTS            |

Si defines las variables cloud en `.env`, se usa el proveedor cloud
correspondiente; si no, se usa el fallback gratuito. La respuesta JSON es
idéntica en ambos modos.

## Prerrequisitos

### Para correr gratis (sin tarjeta)
- Node.js 20.
- Conexión a internet (los fallbacks gratuitos son APIs públicas).
- Nada más: OCR.space usa la clave demo `helloworld`, MyMemory y Google
  Translate TTS no requieren clave.

### Para correr en modo cloud (lo que pide la guía)
- **GCP**: proyecto con la *Cloud Vision API* habilitada y un *Service Account*
  JSON. Variable `GOOGLE_APPLICATION_CREDENTIALS` apuntando al JSON.
- **Azure**: recurso *Translator* (tier gratuito F0: 2M chars/mes). Variables
  `AZURE_TRANSLATOR_KEY` y `AZURE_TRANSLATOR_REGION`.
- **AWS**: usuario IAM con permiso `polly:SynthesizeSpeech`. Variables
  `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_REGION`.

> AWS y Azure exigen registrar una tarjeta para crear los recursos, aunque
> dentro del *free tier* no cobran.

Copia `.env.example` a `.env` y rellena lo que necesites:

```bash
cp .env.example .env
```

## Cómo correr local

```bash
npm install
npm run start:process          # backend en http://localhost:3002
# luego abre frontend/index.html en el navegador
```

En el frontend, deja la URL del backend en `http://localhost:3002`, sube una
imagen con texto y pulsa **Procesar imagen**. Verás el texto extraído, su
traducción al inglés y el audio reproducible.

> El handler original de solo-OCR sigue disponible con `npm start`
> (puerto 3001, handler `visionai`).

## Cómo desplegar

### Backend (Google Cloud Functions)

```bash
npm run deploy:process
# equivale a:
# gcloud functions deploy process --runtime nodejs20 \
#   --trigger-http --allow-unauthenticated --entry-point process
```

Configura las variables de entorno cloud en la consola de GCP o con
`--set-env-vars`. Tras desplegar, copia la URL de la función y pégala en el
campo "URL del backend" del frontend.

### Frontend (estático)

`frontend/index.html` es autocontenido (HTML + CSS + JS, sin dependencias).
Puedes hostearlo en:
- **Cloud Storage** (bucket público con *website hosting*),
- **Netlify** (arrastrar la carpeta `frontend/`),
- **GitHub Pages** (servir `frontend/`).

## Endpoints

| Método y ruta | Handler | Comportamiento |
|---------------|---------|----------------|
| `POST /`      | `visionai` | OCR / detección de objetos (comportamiento original). Body: `{ image, feature, filename }` con `feature` = `OCR` \| `DETECT` \| `BOTH`. |
| `POST /`      | `process`  | Pipeline completo OCR + Traducción + TTS. Body: `{ image, filename }`. |

> Ambos handlers viven en el mismo `index.js` pero se despliegan/arrancan por
> separado vía su `--target` / `--entry-point`.

### Forma de la respuesta de `process`

```json
{
  "ocr":         { "service": "Google Cloud Vision API", "full_text": "...", "detected_language": "...", "word_count": 0, "blocks": [] },
  "translation": { "service": "Azure AI Translator", "source_text": "...", "translated_text": "...", "target_lang": "en" },
  "audio":       { "service": "AWS Polly", "mime": "audio/mpeg", "data": "<base64>", "voice": "Joanna" },
  "timestamp":   "2026-01-01T00:00:00.000Z",
  "providers_used": ["GCP", "Azure", "AWS"]
}
```

Errores parciales (no abortan el pipeline):
- Sin texto en la imagen → `{ ocr, translation: null, audio: null, warning: "No text detected in image" }`.
- Falla la traducción → `{ ocr, translation: null, audio: null, error: "translation failed: ..." }`.
- Falla el TTS → `{ ocr, translation, audio: null, error: "tts failed: ..." }`.

## Nota sobre detección de objetos (bonus)

El handler `visionai` conserva `OBJECT_LOCALIZATION` (`feature: "DETECT"` o
`"BOTH"`) aunque la guía no lo pida. Se deja como funcionalidad extra.
