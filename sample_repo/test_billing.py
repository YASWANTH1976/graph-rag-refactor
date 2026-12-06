from billing import calculate_total
from checkout import process_checkout
from refund import issue_refund


def test_calculate_total():
    assert calculate_total(100.0) == 118.0


def test_checkout():
    assert process_checkout([50.0, 50.0]) == 118.0


def test_refund():
    assert issue_refund(200.0) == 236.0