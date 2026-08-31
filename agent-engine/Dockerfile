# Agent Engine (Python/LangGraph). Build context is agent-engine/:
#   docker build -f agent-engine/Dockerfile agent-engine
FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

WORKDIR /srv
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

COPY app app

RUN useradd --create-home --uid 10001 engine
USER engine

EXPOSE 8000
# Settings come from the environment; no .env is baked into the image.
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
