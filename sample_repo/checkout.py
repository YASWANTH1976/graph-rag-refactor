from billing import calculate_total


def process_checkout(items: list[float]) -> float:
    subtotal = sum(items)
    return calculate_total(subtotal)