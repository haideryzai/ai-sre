from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    port: int = 8000
    log_level: str = "info"

    backend_url: str = "http://localhost:4000"
    internal_api_secret: str = "dev-internal-secret-change-me"

    prometheus_url: str = "http://localhost:9090"
    loki_url: str = "http://localhost:3100"

    # anthropic | openai | mock
    llm_provider: str = "anthropic"
    llm_model: str = "claude-sonnet-4-6"
    anthropic_api_key: str = ""
    openai_api_key: str = ""
    openai_model: str = "gpt-4o"


settings = Settings()
