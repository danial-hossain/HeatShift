"""All constants live here. Nothing is hardcoded elsewhere."""

# ---- Work/rest table ----
# TODO: fill these from the ACGIH / OSHA work-rest table yourself.
# Each row: (max WBGT in C for this row, fraction of each hour that may be worked)
# These numbers are PLACEHOLDERS so the code runs. They are NOT real limits.
WORK_REST_TABLE = {
    "light":    [(28.0, 1.00), (30.0, 0.75), (31.5, 0.50), (32.5, 0.25)],
    "moderate": [(26.0, 1.00), (28.0, 0.75), (29.5, 0.50), (31.0, 0.25)],
    "heavy":    [(24.0, 1.00), (26.0, 0.75), (28.0, 0.50), (30.0, 0.25)],
}

# Above the last threshold in the table: no work allowed
FRACTION_ABOVE_TABLE = 0.0

# Approximate indoor WBGT (no globe sensor): WBGT = W_NWB * Tnwb + W_AIR * Tair
W_NWB = 0.7
W_AIR = 0.3

# Slot length used by the optimizer
SLOT_MINUTES = 15