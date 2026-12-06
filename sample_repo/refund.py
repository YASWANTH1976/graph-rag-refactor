from billing import calculate_total


def issue_refund(order_total: float) -> float:
    return calculate_total(order_total)