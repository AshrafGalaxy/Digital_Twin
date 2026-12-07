"""
weather_client.py

Live Weather & Atmospheric Air Quality Ingestion Client for the Corridor.
Integrates Open-Meteo Weather API and Open-Meteo Atmospheric Air Quality API
with asynchronous caching and graceful mathematical diurnal/seasonal fallback (§5.4).
"""

import math
from datetime import datetime, timezone
from typing import Any, Dict, Optional
import httpx


def deg_to_cardinal(deg: float) -> str:
    """Converts wind direction degrees to a cardinal label (e.g. 245° -> 'WSW (245°)')."""
    dirs = [
        "N", "NNE", "NE", "ENE",
        "E", "ESE", "SE", "SSE",
        "S", "SSW", "SW", "WSW",
        "W", "WNW", "NW", "NNW"
    ]
    ix = int((deg + 11.25) / 22.5) % 16
    return f"{dirs[ix]} ({int(round(deg))}°)"


def compute_india_naaqs_aqi(pm25: float, pm10: float) -> Dict[str, Any]:
    """
    Computes India National Ambient Air Quality Index (NAAQS) composite and sub-indices
    from PM2.5 and PM10 concentrations (µg/m³).
    """
    # PM2.5 Sub-index
    if pm25 <= 30.0:
        sub_pm25 = (pm25 / 30.0) * 50.0
    elif pm25 <= 60.0:
        sub_pm25 = 50.0 + ((pm25 - 30.0) / 30.0) * 50.0
    elif pm25 <= 90.0:
        sub_pm25 = 100.0 + ((pm25 - 60.0) / 30.0) * 100.0
    elif pm25 <= 120.0:
        sub_pm25 = 200.0 + ((pm25 - 90.0) / 30.0) * 100.0
    elif pm25 <= 250.0:
        sub_pm25 = 300.0 + ((pm25 - 120.0) / 130.0) * 100.0
    else:
        sub_pm25 = min(500.0, 400.0 + ((pm25 - 250.0) / 100.0) * 100.0)

    # PM10 Sub-index
    if pm10 <= 50.0:
        sub_pm10 = (pm10 / 50.0) * 50.0
    elif pm10 <= 100.0:
        sub_pm10 = 50.0 + ((pm10 - 50.0) / 50.0) * 50.0
    elif pm10 <= 250.0:
        sub_pm10 = 100.0 + ((pm10 - 100.0) / 150.0) * 100.0
    elif pm10 <= 350.0:
        sub_pm10 = 200.0 + ((pm10 - 250.0) / 100.0) * 100.0
    elif pm10 <= 430.0:
        sub_pm10 = 300.0 + ((pm10 - 350.0) / 80.0) * 100.0
    else:
        sub_pm10 = min(500.0, 400.0 + ((pm10 - 430.0) / 100.0) * 100.0)

    aqi_val = int(round(max(sub_pm25, sub_pm10)))
    determining_pollutant = "PM2.5" if sub_pm25 >= sub_pm10 else "PM10"

    if aqi_val <= 50:
        category = "Good"
    elif aqi_val <= 100:
        category = "Satisfactory"
    elif aqi_val <= 200:
        category = "Moderate"
    elif aqi_val <= 300:
        category = "Poor"
    elif aqi_val <= 400:
        category = "Very Poor"
    else:
        category = "Severe"

    return {
        "aqi": aqi_val,
        "category": category,
        "determiningPollutant": determining_pollutant,
        "subIndexPm25": round(sub_pm25, 1),
        "subIndexPm10": round(sub_pm10, 1)
    }


class OpenMeteoWeatherClient:
    """
    Fetches real-time ambient weather and air quality for a target coordinate pair.
    Defaults to reference corridor coordinates (18.5679 N, 73.9143 E) when omitted.
    Implements a coordinate-keyed 60-second in-memory cache and deterministic diurnal fallback.
    """

    LATITUDE: float = 18.5679
    LONGITUDE: float = 73.9143
    WEATHER_ENDPOINT: str = "https://api.open-meteo.com/v1/forecast"
    AIR_QUALITY_ENDPOINT: str = "https://air-quality-api.open-meteo.com/v1/air-quality"
    CACHE_TTL_SECONDS: int = 60

    def __init__(self, timeout_seconds: float = 2.5):
        self.timeout_seconds = timeout_seconds
        self._cached_reading: Optional[Dict[str, Any]] = None
        self._cache_timestamp: float = 0.0
        self._cache_by_coord: Dict[tuple[float, float], tuple[float, Dict[str, Any]]] = {}

    async def get_current_weather(
        self,
        force_refresh: bool = False,
        latitude: Optional[float] = None,
        longitude: Optional[float] = None,
        source_id_suffix: Optional[str] = None,
    ) -> Dict[str, Any]:
        """
        Retrieves ambient weather and air quality conditions for `(latitude, longitude)`.
        Returns coordinate-keyed cached value within TTL unless `force_refresh=True`.
        Falls back to deterministic diurnal curve on network timeout or failure.
        """
        now = datetime.now(timezone.utc)
        now_epoch = now.timestamp()
        target_lat = float(latitude) if latitude is not None else self.LATITUDE
        target_lon = float(longitude) if longitude is not None else self.LONGITUDE
        coord_key = (round(target_lat, 3), round(target_lon, 3))

        if not force_refresh and coord_key in self._cache_by_coord:
            cached_ts, cached_val = self._cache_by_coord[coord_key]
            if (now_epoch - cached_ts) < self.CACHE_TTL_SECONDS:
                return cached_val

        try:
            weather_params = {
                "latitude": target_lat,
                "longitude": target_lon,
                "current": (
                    "temperature_2m,relative_humidity_2m,apparent_temperature,"
                    "precipitation,surface_pressure,wind_speed_10m,wind_direction_10m"
                ),
                "timezone": "UTC"
            }
            aq_params = {
                "latitude": target_lat,
                "longitude": target_lon,
                "current": "pm10,pm2_5,carbon_monoxide,nitrogen_dioxide,sulphur_dioxide,ozone",
                "timezone": "UTC"
            }

            async with httpx.AsyncClient(timeout=self.timeout_seconds) as client:
                weather_resp = await client.get(self.WEATHER_ENDPOINT, params=weather_params)
                aq_resp = await client.get(self.AIR_QUALITY_ENDPOINT, params=aq_params)

                if weather_resp.status_code == 200:
                    w_data = weather_resp.json().get("current", {})
                    aq_data = aq_resp.json().get("current", {}) if aq_resp.status_code == 200 else {}

                    temp_c = float(w_data["temperature_2m"]) if w_data.get("temperature_2m") is not None else None
                    humidity = float(w_data["relative_humidity_2m"]) if w_data.get("relative_humidity_2m") is not None else None
                    apparent_temp = (
                        round(float(w_data["apparent_temperature"]), 1)
                        if w_data.get("apparent_temperature") is not None
                        else None
                    )
                    pressure = (
                        round(float(w_data["surface_pressure"]), 1)
                        if w_data.get("surface_pressure") is not None
                        else None
                    )
                    precip = float(w_data.get("precipitation") or 0.0)
                    wind_speed = float(w_data["wind_speed_10m"]) if w_data.get("wind_speed_10m") is not None else 0.0
                    wind_dir_deg = float(w_data["wind_direction_10m"]) if w_data.get("wind_direction_10m") is not None else 0.0

                    if temp_c is not None and humidity is not None:
                        pm25 = float(aq_data.get("pm2_5") if aq_data.get("pm2_5") is not None else 0.0)
                        pm10 = float(aq_data.get("pm10") if aq_data.get("pm10") is not None else 0.0)
                        no2 = float(aq_data.get("nitrogen_dioxide") if aq_data.get("nitrogen_dioxide") is not None else 0.0)
                        co = round(float(aq_data["carbon_monoxide"]), 1) if aq_data.get("carbon_monoxide") is not None else None
                        so2 = round(float(aq_data["sulphur_dioxide"]), 1) if aq_data.get("sulphur_dioxide") is not None else None
                        o3 = round(float(aq_data["ozone"]), 1) if aq_data.get("ozone") is not None else None

                        naaqs = compute_india_naaqs_aqi(pm25, pm10)

                        reading = {
                            "temperature_c": round(temp_c, 1),
                            "humidity_pct": round(humidity, 1),
                            "apparent_temp_c": apparent_temp,
                            "surface_pressure_hpa": pressure,
                            "precipitation_mm": round(precip, 2),
                            "wind_speed_kmh": round(wind_speed, 1),
                            "wind_direction_deg": round(wind_dir_deg, 1),
                            "wind_direction_cardinal": deg_to_cardinal(wind_dir_deg),
                            "pm25": round(pm25, 1),
                            "pm10": round(pm10, 1),
                            "no2": round(no2, 1),
                            "co": co,
                            "so2": so2,
                            "o3": o3,
                            "aqi": naaqs["aqi"],
                            "aqi_category": naaqs["category"],
                            "determining_pollutant": naaqs["determiningPollutant"],
                            "source_mode": "LIVE",
                            "source_id": f"openmeteo:{source_id_suffix or 'corridor-atmospheric-feed'}",
                            "observed_at": now.isoformat(),
                            "data_quality_score": 1.0,
                            "data_quality_status": "valid"
                        }
                        self._cached_reading = reading
                        self._cache_timestamp = now_epoch
                        self._cache_by_coord[coord_key] = (now_epoch, reading)
                        return reading
        except Exception:
            # Non-blocking fallback to documented diurnal model on network dropout/timeout
            pass

        return self._compute_diurnal_fallback(now, source_id_suffix=source_id_suffix)

    def _compute_diurnal_fallback(
        self,
        now: datetime,
        source_id_suffix: Optional[str] = None,
    ) -> Dict[str, Any]:
        """
        Computes deterministic diurnal ambient weather and air quality curve when upstream feeds are offline.
        Omits fabricated surface pressure or apparent temperature sensors.
        """
        hour = now.hour + (now.minute / 60.0)
        temp_c = 24.0 + 8.0 * math.sin((hour - 8.0) * math.pi / 12.0)
        humidity = 65.0 - 20.0 * math.sin((hour - 8.0) * math.pi / 12.0)
        wind_speed = 9.0 + 4.5 * math.sin((hour - 10.0) * math.pi / 12.0)
        wind_dir = 230.0 + 25.0 * math.cos(hour * math.pi / 12.0)

        # Diurnal particulate curve: peaks during morning and evening rush hours
        rush = math.exp(-((hour - 9.5) ** 2) / 4.0) + math.exp(-((hour - 19.5) ** 2) / 4.0)
        pm25 = 38.0 + 26.0 * rush
        pm10 = 72.0 + 42.0 * rush
        no2 = 28.0 + 22.0 * rush

        naaqs = compute_india_naaqs_aqi(pm25, pm10)

        suffix = source_id_suffix or "pune-corridor"
        fallback = {
            "temperature_c": round(temp_c, 1),
            "humidity_pct": round(max(30.0, min(95.0, humidity)), 1),
            "apparent_temp_c": None,
            "surface_pressure_hpa": None,
            "precipitation_mm": 0.0,
            "wind_speed_kmh": round(max(3.0, wind_speed), 1),
            "wind_direction_deg": round(wind_dir % 360, 1),
            "wind_direction_cardinal": deg_to_cardinal(wind_dir),
            "pm25": round(pm25, 1),
            "pm10": round(pm10, 1),
            "no2": round(no2, 1),
            "co": round(410.0 + 80.0 * rush, 1),
            "so2": 11.5,
            "o3": round(35.0 + 15.0 * math.sin(max(0, hour - 11.0) * math.pi / 8.0), 1),
            "aqi": naaqs["aqi"],
            "aqi_category": naaqs["category"],
            "determining_pollutant": naaqs["determiningPollutant"],
            "source_mode": "SIMULATION",
            "source_id": f"diurnal-atmospheric-model:{suffix}",
            "observed_at": now.isoformat(),
            "data_quality_score": 0.88,
            "data_quality_status": "valid"
        }
        return fallback
