FROM python:3.12-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg tzdata && rm -rf /var/lib/apt/lists/*
RUN pip install --no-cache-dir ptts==0.8.1 numpy num2words==0.5.14
WORKDIR /app
COPY worker.py normalise.py .
ENV PYTHONUNBUFFERED=1 DATA_DIR=/data MODEL_DIR=/models/phonon-40m-fr HF_HOME=/models/hf XDG_CACHE_HOME=/models/cache HOME=/tmp
CMD ["python", "worker.py"]
