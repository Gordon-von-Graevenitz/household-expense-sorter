import pytest
from django.test import Client
from django.urls import reverse
from django.utils import timezone

from ledger.models import Household, HouseholdInvitation, HouseholdMembership, Partner, Transaction

from .test_views import upload

pytestmark = pytest.mark.django_db


@pytest.mark.parametrize(
    ("route", "args"),
    [
        ("dashboard", []),
        ("upload", []),
        ("update_ratio", []),
        ("record_payment", []),
        ("delete_import", [1]),
        ("transaction_action", [1]),
        ("set_category", [1]),
        ("disable_rule", [1]),
        ("invite_partner", []),
    ],
)
def test_ledger_requires_login(client, route, args):
    response = client.post(reverse(f"ledger:{route}", args=args))
    assert response.url.startswith(reverse("login") + "?next=")


def test_sign_in_and_create_household(client, django_user_model):
    django_user_model.objects.create_user(username="owner", password="test-passphrase-42")
    legacy = Household.objects.create(name="Existing ledger")
    login = client.post(reverse("login"), {"username": "owner", "password": "test-passphrase-42"})
    assert login.url == reverse("ledger:dashboard")
    response = client.get(login.url)
    assert response.url == reverse("ledger:onboarding")
    response = client.post(response.url, {"name": "New household"})
    assert response.url == login.url
    membership = HouseholdMembership.objects.get()
    assert membership.household.name == "New household"
    assert membership.household_id != legacy.pk
    assert membership.partner == Partner.A
    assert client.post(reverse("logout")).url == reverse("login")


def test_only_invited_account_can_join_and_edit_shared_ledger(client, django_user_model):
    owner = django_user_model.objects.create_user(username="owner")
    partner = django_user_model.objects.create_user(username="partner")
    stranger = django_user_model.objects.create_user(username="stranger")
    client.force_login(owner)
    client.post(reverse("ledger:onboarding"), {"name": "Shared household"})
    household = Household.objects.get()
    assert (
        client.post(reverse("ledger:invite_partner"), {"username": partner.username}).status_code
        == 302
    )
    accept_url = reverse("ledger:accept_invitation", args=[household.pk])
    partner_client = Client()
    partner_client.force_login(stranger)
    assert partner_client.post(accept_url).status_code == 404
    partner_client.force_login(partner)
    assert b"Join Shared household" in partner_client.get(reverse("ledger:onboarding")).content
    assert partner_client.post(accept_url).url == reverse("ledger:dashboard")
    assert not HouseholdInvitation.objects.exists()
    assert partner_client.get(reverse("ledger:invite_partner")).status_code == 404
    upload(
        partner_client,
        Partner.B,
        "july.csv",
        "Date,Description,Amount\n03/07/2026,Shared shop,-20.00\n",
    )
    assert b"Shared shop" in client.get(reverse("ledger:dashboard"), {"month": "2026-07"}).content


def test_expired_invitation_cannot_be_accepted(client, django_user_model):
    recipient = django_user_model.objects.create_user(username="recipient")
    household = Household.objects.create()
    HouseholdInvitation.objects.create(
        household=household, recipient=recipient, expires_at=timezone.now()
    )
    client.force_login(recipient)
    assert client.post(reverse("ledger:accept_invitation", args=[household.pk])).status_code == 404
    assert not HouseholdMembership.objects.exists()


def test_households_cannot_read_or_change_each_others_data(client, django_user_model):
    first = django_user_model.objects.create_user(username="first")
    second = django_user_model.objects.create_user(username="second")
    client.force_login(first)
    client.post(reverse("ledger:onboarding"), {"name": "First household"})
    upload(
        client, Partner.A, "july.csv", "Date,Description,Amount\n03/07/2026,Private shop,-20.00\n"
    )
    item = Transaction.objects.get()
    client.force_login(second)
    client.post(reverse("ledger:onboarding"), {"name": "Second household"})
    assert (
        b"Private shop" not in client.get(reverse("ledger:dashboard"), {"month": "2026-07"}).content
    )
    assert (
        client.post(
            reverse("ledger:transaction_action", args=[item.pk]), {"action": "exclude"}
        ).status_code
        == 404
    )
    assert client.post(reverse("ledger:set_category", args=[item.pk])).status_code == 404
    assert (
        client.post(reverse("ledger:delete_import", args=[item.import_batch_id])).status_code == 404
    )
    item.refresh_from_db()
    assert item.included
