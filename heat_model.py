"""Heat model: temperature + humidity -> wet-bulb -> approx WBGT -> work/rest."""
import math
import config


def stull_wet_bulb(temp_c: float, rh_percent: float) -> float:
    """Stull (2011) wet-bulb approximation.
    Valid roughly for RH 5-99% and T -20..50 C at sea level."""
    t, rh = temp_c, rh_percent
    return (
        t * math.atan(0.151977 * math.sqrt(rh + 8.313659))
        + math.atan(t + rh)
        - math.atan(rh - 1.676331)
        + 0.00391838 * rh ** 1.5 * math.atan(0.023101 * rh)
        - 4.686035
    )


def approx_wbgt(temp_c: float, rh_percent: float) -> float:
    """Approximate indoor WBGT without a globe sensor.
    We treat natural wet-bulb as the Stull wet-bulb (an approximation)."""
    tnwb = stull_wet_bulb(temp_c, rh_percent)
    return config.W_NWB * tnwb + config.W_AIR * temp_c


def work_fraction(wbgt: float, intensity: str = "moderate") -> float:
    """Fraction of each hour a worker may work at this WBGT (1.0 = no limit)."""
    for max_wbgt, fraction in config.WORK_REST_TABLE[intensity]:
        if wbgt <= max_wbgt:
            return fraction
    return config.FRACTION_ABOVE_TABLE


def zone_status(wbgt: float, intensity: str = "moderate") -> str:
    """green / yellow / red for the dashboard."""
    f = work_fraction(wbgt, intensity)
    if f >= 1.0:
        return "green"
    if f >= 0.5:
        return "yellow"
    return "red"


if __name__ == "__main__":
    for temp in (24, 30, 35, 40):
        w = approx_wbgt(temp, 60)
        print(f"T={temp}C RH=60% -> WBGT={w:.1f}  work={work_fraction(w):.2f}  {zone_status(w)}")