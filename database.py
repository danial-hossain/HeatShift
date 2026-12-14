"""SQLAlchemy persistence for sensor readings, decisions, and exposure history."""
from datetime import datetime, timezone
from pathlib import Path
from typing import Generator

from sqlalchemy import DateTime, Float, ForeignKey, Integer, String, Text, create_engine
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, sessionmaker

import settings


class Base(DeclarativeBase):
    pass


class SensorReading(Base):
    __tablename__ = "sensor_readings"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    zone: Mapped[str] = mapped_column(String(40), index=True)
    temp_c: Mapped[float] = mapped_column(Float)
    humidity_percent: Mapped[float] = mapped_column(Float)
    wbgt_c: Mapped[float] = mapped_column(Float)
    source: Mapped[str] = mapped_column(String(40), default="mqtt")
    recorded_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)


class Decision(Base):
    __tablename__ = "decisions"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)
    status: Mapped[str] = mapped_column(String(24), index=True)
    plan_json: Mapped[str] = mapped_column(Text)
    reason: Mapped[str | None] = mapped_column(Text, nullable=True)


class WorkerExposure(Base):
    __tablename__ = "worker_exposure"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    worker_id: Mapped[str] = mapped_column(String(40), index=True)
    slot_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)
    station_id: Mapped[str | None] = mapped_column(String(40), nullable=True)
    load: Mapped[float] = mapped_column(Float, default=0.0)
    wbgt_c: Mapped[float | None] = mapped_column(Float, nullable=True)
    decision_id: Mapped[int] = mapped_column(ForeignKey("decisions.id"))


class StationSlotHistory(Base):
    __tablename__ = "station_slot_history"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    station_id: Mapped[str] = mapped_column(String(40), index=True)
    slot_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)
    was_empty: Mapped[bool] = mapped_column(default=False)
    decision_id: Mapped[int] = mapped_column(ForeignKey("decisions.id"))


engine = None
SessionLocal = None


def _database_url(url: str) -> str:
    if not url:
        db_path = Path(__file__).resolve().parent / "data" / "heatshift.db"
        db_path.parent.mkdir(parents=True, exist_ok=True)
        return "sqlite:///" + db_path.as_posix()
    if url.startswith("postgres://"):
        return url.replace("postgres://", "postgresql+psycopg://", 1)
    if url.startswith("postgresql://") and "+psycopg" not in url:
        return url.replace("postgresql://", "postgresql+psycopg://", 1)
    return url


def configure_database(url: str | None = None) -> None:
    """Configure the engine; used by tests to provide an isolated SQLite database."""
    global engine, SessionLocal
    resolved_url = _database_url(settings.DATABASE_URL if url is None else url)
    options = {"pool_pre_ping": True}
    if resolved_url.startswith("sqlite:"):
        options["connect_args"] = {"check_same_thread": False}
    if engine is not None:
        engine.dispose()
    engine = create_engine(resolved_url, **options)
    SessionLocal = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)


def init_db() -> None:
    if engine is None:
        configure_database()
    Base.metadata.create_all(bind=engine)


def get_session() -> Generator:
    if SessionLocal is None:
        configure_database()
    session = SessionLocal()
    try:
        yield session
    finally:
        session.close()


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


configure_database()
