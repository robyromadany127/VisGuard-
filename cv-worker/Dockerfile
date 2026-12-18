FROM python:3.11-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    OCR_BACKEND=rapidocr \
    HOME=/home/appuser

RUN apt-get update && apt-get install -y --no-install-recommends \
    libgl1 \
    libglib2.0-0 \
    libgomp1 \
    fonts-dejavu-core \
    && rm -rf /var/lib/apt/lists/* \
    && useradd -m -u 10001 appuser

WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# Pre-download RapidOCR ONNX models during image build so runtime stays strictly offline-capable,
# while runtime initialization remains Lazy (loaded=False at container boot).
RUN python -c "from rapidocr import RapidOCR; RapidOCR()" \
    && mkdir -p /data/artifacts \
    && chown -R 10001:10001 /app /data /home/appuser \
    && chmod -R a+rX /usr/local/lib/python3.11/site-packages

COPY --chown=10001:10001 app ./app
USER 10001

EXPOSE 8001
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8001"]
