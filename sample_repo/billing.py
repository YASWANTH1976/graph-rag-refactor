def calculate_total(amount: float) -> float:
    tax = amount * 0.18
    return round(amount + tax, 2)