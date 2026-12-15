import pytest
from django.core.files.uploadedfile import SimpleUploadedFile
from django.urls import reverse

from ledger.models import (
    ExclusionRule,
    Household,
    HouseholdMembership,
    ImportBatch,
    Partner,
    Payment,
    Transaction,
)

pytestmark = pytest.mark.django_db


@pytest.fixture(autouse=True)
def signed_in_household(client, django_user_model):
    user = django_user_model.objects.create_user(username="owner")
    HouseholdMembership.objects.create(
        user=user, household=Household.objects.create(), partner=Partner.A
    )
    client.force_login(user)


def upload(client, partner, filename, rows):
    statement = SimpleUploadedFile(filename, rows.encode(), content_type="text/csv")
    return client.post(
        reverse("ledger:upload"),
        {
            "partner": partner,
            "statement": statement,
            "currency": "EUR",
            "expense_direction": "negative",
        },
    )


def test_dashboard_renders_two_upload_panels(client):
    response = client.get(reverse("ledger:dashboard"))

    assert response.status_code == 200
    assert response.content.count(b'name="statement"') == 2
    assert b"Partner A" in response.content
    assert b"Partner B" in response.content


def test_upload_redirects_to_statement_month(client):
    response = upload(
        client,
        Partner.A,
        "july.csv",
        "Date,Description,Amount\n03/07/2026,Groceries,-20.00\n",
    )

    assert response.status_code == 302
    assert "month=2026-07" in response.url
    assert Transaction.objects.get().amount_minor == 2000


def test_google_sheets_export_data_contains_only_included_rows(client):
    upload(
        client,
        Partner.A,
        "july.csv",
        "Date,Description,Category,Amount\n"
        "03/07/2026,Included shop,Groceries,-20.00\n"
        "04/07/2026,Excluded shop,Shopping,-30.00\n",
    )
    excluded = Transaction.objects.get(description="Excluded shop")
    excluded.included = False
    excluded.save(update_fields=["included"])

    response = client.get(
        reverse("ledger:dashboard"),
        {"month": "2026-07", "currency": "EUR"},
    )
    content = response.content.decode()

    assert response.status_code == 200
    assert "Copy for Google Sheets" in content
    assert content.count("data-export-row") == 1
    assert 'data-export-date="03.07.2026"' in content
    assert 'data-export-category="Groceries"' in content
    assert 'data-export-details="Included shop"' in content
    assert 'data-export-amount="20.00"' in content
    assert f'id="transaction-{excluded.id}"' in content
    assert content.count("data-preserve-scroll") == 4
    assert 'data-excluded-toggle="partner-A-transactions"' in content
    assert 'aria-controls="partner-A-transactions"' in content
    assert 'class="excluded-row"' in content
    assert 'data-excluded-empty' in content
    assert 'data-transaction-filters="partner-A-transactions"' in content
    assert 'data-date="2026-07-03"' in content
    assert 'data-amount="2000"' in content
    assert 'data-amount="3000"' in content
    assert 'data-category="none"' in content
    assert 'id="partner-A-scroll" tabindex="0"' in content
    assert 'role="region"' in content
    assert 'data-scroll-scope=' in content


def test_custom_category_rule_applies_only_on_future_imports(client):
    upload(
        client,
        Partner.A,
        "july.csv",
        "Date,Description,Type,Amount\n"
        "03/07/2026,WOLT BERLIN,Card,-20.00\n"
        "04/07/2026,WOLT LEIPZIG,Card,-30.00\n",
    )
    edited = Transaction.objects.get(description="WOLT BERLIN")
    response = client.post(
        reverse("ledger:set_category", args=[edited.pk]),
        {"new_category": "Restaurants", "remember": "on", "match_text": "  wOlT  "},
        follow=True,
    )

    assert response.status_code == 200
    assert b'data-export-category="Restaurants"' in response.content
    edited.refresh_from_db()
    assert edited.category == "Card"
    assert edited.custom_category.name == "Restaurants"
    assert Transaction.objects.get(description="WOLT LEIPZIG").custom_category is None

    upload(
        client,
        Partner.B,
        "august.csv",
        "Date,Description,Type,Amount\n"
        "03/08/2026,Payment to Wolt Hamburg,Card,-40.00\n"
        "04/08/2026,Other merchant,Card,-50.00\n",
    )
    assert Transaction.objects.get(description="Payment to Wolt Hamburg").custom_category == (
        edited.custom_category
    )
    assert Transaction.objects.get(description="Other merchant").custom_category is None


def test_clear_import_deletes_only_that_batch_and_its_transactions(client):
    upload(
        client,
        Partner.A,
        "july.csv",
        "Date,Description,Amount\n03/07/2026,Groceries,-20.00\n",
    )
    batch = ImportBatch.objects.get()

    response = client.post(
        reverse("ledger:delete_import", args=[batch.id]),
        {"month": "2026-07", "currency": "EUR"},
    )

    assert response.status_code == 302
    assert ImportBatch.objects.count() == 0
    assert Transaction.objects.count() == 0


def test_replace_upload_swaps_the_selected_batch(client):
    upload(
        client,
        Partner.A,
        "first.csv",
        "Date,Description,Amount\n03/07/2026,Old merchant,-20.00\n",
    )
    original = ImportBatch.objects.get()
    replacement = SimpleUploadedFile(
        "replacement.csv",
        b"Date,Description,Amount\n04/07/2026,New merchant,-30.00\n",
        content_type="text/csv",
    )

    response = client.post(
        reverse("ledger:upload"),
        {
            "partner": Partner.A,
            "replace_batch_id": original.id,
            "statement": replacement,
            "currency": "EUR",
            "expense_direction": "negative",
        },
    )

    assert response.status_code == 302
    assert ImportBatch.objects.count() == 1
    assert Transaction.objects.get().description == "New merchant"


def test_always_exclude_creates_rule_and_excludes_matching_transactions(client):
    upload(
        client,
        Partner.A,
        "a.csv",
        "Date,Description,Amount\n03/07/2026,Netflix,-17.99\n",
    )
    item = Transaction.objects.get()

    response = client.post(
        reverse("ledger:transaction_action", args=[item.id]),
        {"action": "always"},
    )

    assert response.status_code == 302
    item.refresh_from_db()
    assert item.included is False
    assert ExclusionRule.objects.filter(match_value="NETFLIX", active=True).exists()


def test_record_payment_closes_outstanding_settlement(client):
    upload(
        client,
        Partner.A,
        "a.csv",
        "Date,Description,Amount\n03/07/2026,A expense,-200.00\n",
    )
    upload(
        client,
        Partner.B,
        "b.csv",
        "Date,Description,Amount\n03/07/2026,B expense,-800.00\n",
    )

    response = client.post(
        reverse("ledger:record_payment"),
        {"month": "2026-07", "currency": "EUR", "paid_on": "2026-08-01", "note": "Transfer"},
    )

    assert response.status_code == 302
    payment = Payment.objects.get()
    assert payment.payer == Partner.A
    assert payment.amount_minor == 30000


def test_ratio_update_is_stored_as_basis_points(client):
    household = Household.objects.get()

    response = client.post(
        reverse("ledger:update_ratio"),
        {"month": "2026-07", "currency": "EUR", "partner_a_percent": 60},
    )

    assert response.status_code == 302
    assert household.monthly_splits.get().split_a_basis_points == 6000
    july = client.get(reverse("ledger:dashboard"), {"month": "2026-07"})
    august = client.get(reverse("ledger:dashboard"), {"month": "2026-08"})
    assert july.context["ratio_a"] == 60
    assert august.context["ratio_a"] == 50


def test_recorded_settlement_survives_ratio_change_and_removed_import(client):
    upload(client, Partner.A, "july.csv", "Date,Description,Amount\n03/07/2026,Shop,-20.00\n")
    period = {"month": "2026-07", "currency": "EUR"}
    payment = {**period, "paid_on": "2026-08-01"}
    client.post(reverse("ledger:record_payment"), payment)
    client.post(reverse("ledger:update_ratio"), {**period, "partner_a_percent": 75})
    client.post(reverse("ledger:delete_import", args=[ImportBatch.objects.get().pk]), period)
    client.post(reverse("ledger:record_payment"), payment)

    response = client.get(reverse("ledger:dashboard"), period)
    assert response.context["summary"]["total"] == 2000
    assert response.context["summary"]["outstanding_minor"] == 0
    assert response.context["settlement_ratio_a"] == 50
    assert response.context["ratio_a"] == 50
    assert response.context["ratio_locked"]
    assert Household.objects.get().monthly_splits.get().split_a_basis_points == 5000
    recorded = Payment.objects.get()
    assert recorded.amount_minor == 1000
    assert recorded.payer == Partner.B
