from __future__ import annotations

from datetime import date, timedelta
from functools import wraps

from django.contrib import messages
from django.contrib.auth import get_user_model
from django.contrib.auth.decorators import login_required
from django.db import transaction
from django.http import HttpRequest, HttpResponse
from django.shortcuts import get_object_or_404, redirect, render
from django.urls import reverse
from django.utils import timezone
from django.views.decorators.cache import never_cache
from django.views.decorators.http import require_POST

from .forms import (
    CategoryForm,
    HouseholdForm,
    InvitationForm,
    PaymentForm,
    RatioForm,
    UploadStatementForm,
)
from .models import (
    ExclusionRule,
    Household,
    HouseholdInvitation,
    HouseholdMembership,
    Partner,
    Payment,
    Settlement,
    Transaction,
)
from .services import (
    DuplicateImport,
    ImportProblem,
    calculate_settlement,
    import_statement,
    normalize_merchant,
    round_share,
)


def saved_summary(settlement: Settlement) -> dict[str, int | str]:
    responsibility_a = round_share(settlement.total_minor, settlement.split_a_basis_points)
    return {
        "total": settlement.total_minor,
        "paid_a": settlement.paid_a_minor,
        "paid_b": settlement.paid_b_minor,
        "responsibility_a": responsibility_a,
        "responsibility_b": settlement.total_minor - responsibility_a,
        "payer": settlement.payer,
        "receiver": other_partner(settlement.payer) if settlement.payer else "",
        "amount_due": settlement.amount_due_minor,
    }


def other_partner(payer: str) -> str:
    return Partner.B if payer == Partner.A else Partner.A


def outstanding_payment(summary, payments) -> tuple[str, int]:
    balance = int(summary["amount_due"])
    if summary["payer"] == Partner.B:
        balance = -balance
    for payment in payments:
        balance -= payment.amount_minor if payment.payer == Partner.A else -payment.amount_minor
    return (Partner.A if balance > 0 else Partner.B, abs(balance))


def household_required(view):
    @never_cache
    @login_required
    @wraps(view)
    def protected(request, *args, **kwargs):
        membership = (
            HouseholdMembership.objects.select_related("household")
            .filter(user=request.user)
            .first()
        )
        if membership is None:
            return redirect("ledger:onboarding")
        return view(request, membership.household, *args, **kwargs)

    return protected


@never_cache
@login_required
def onboarding(request):
    form = HouseholdForm(request.POST if request.method == "POST" else None)
    with transaction.atomic():
        user = get_user_model().objects.select_for_update().get(pk=request.user.pk)
        if HouseholdMembership.objects.filter(user=user).exists():
            return redirect("ledger:dashboard")
        if request.method == "POST" and form.is_valid():
            household = form.save()
            HouseholdMembership.objects.create(user=user, household=household, partner=Partner.A)
            return redirect("ledger:dashboard")
    invitations = HouseholdInvitation.objects.filter(
        recipient=request.user, expires_at__gt=timezone.now()
    ).select_related("household")
    return render(request, "ledger/onboarding.html", {"form": form, "invitations": invitations})


@household_required
def invite_partner(request, household):
    get_object_or_404(household.memberships, user=request.user, partner=Partner.A)
    form = InvitationForm(request.POST if request.method == "POST" else None)
    if request.method == "POST" and form.is_valid():
        with transaction.atomic():
            household = Household.objects.select_for_update().get(pk=household.pk)
            recipient = form.cleaned_data["username"]
            if household.memberships.filter(partner=Partner.B).exists():
                form.add_error(None, "This household already has a partner.")
            elif HouseholdMembership.objects.filter(user=recipient).exists():
                form.add_error("username", "This account is already in a household.")
            else:
                HouseholdInvitation.objects.update_or_create(
                    household=household,
                    defaults={
                        "recipient": recipient,
                        "expires_at": timezone.now() + timedelta(days=7),
                    },
                )
                messages.success(
                    request, "Your partner can accept the invitation after signing in."
                )
                return redirect("ledger:dashboard")
    return render(request, "ledger/invite.html", {"form": form})


@never_cache
@login_required
@require_POST
@transaction.atomic
def accept_invitation(request, household_id):
    user = get_user_model().objects.select_for_update().get(pk=request.user.pk)
    if HouseholdMembership.objects.filter(user=user).exists():
        return redirect("ledger:dashboard")
    household = get_object_or_404(Household.objects.select_for_update(), pk=household_id)
    invitation = get_object_or_404(
        HouseholdInvitation, household=household, recipient=user, expires_at__gt=timezone.now()
    )
    if household.memberships.filter(partner=Partner.B).exists():
        messages.error(request, "This household already has a partner.")
        return redirect("ledger:onboarding")
    HouseholdMembership.objects.create(user=user, household=household, partner=Partner.B)
    invitation.delete()
    return redirect("ledger:dashboard")


def parse_month(value: str | None) -> date:
    if value:
        try:
            year, month = (int(part) for part in value.split("-", 1))
            return date(year, month, 1)
        except (TypeError, ValueError):
            pass
    today = timezone.localdate()
    return date(today.year, today.month, 1)


def next_month(month: date) -> date:
    return date(month.year + (month.month == 12), month.month % 12 + 1, 1)


def monthly_split(household: Household, month: date) -> int:
    saved_split = household.monthly_splits.filter(month=month).first()
    if saved_split:
        return saved_split.split_a_basis_points
    return household.default_split_a_basis_points


def dashboard_url(month: date, currency: str) -> str:
    return f"{reverse('ledger:dashboard')}?month={month:%Y-%m}&currency={currency}"


@household_required
def dashboard(request: HttpRequest, household: Household) -> HttpResponse:
    month = parse_month(request.GET.get("month"))
    end = next_month(month)
    month_transactions = household.transactions.filter(
        transaction_date__gte=month, transaction_date__lt=end
    )
    settlements = household.settlements.filter(month=month)
    currencies = sorted(
        set(month_transactions.values_list("currency", flat=True))
        | set(settlements.values_list("currency", flat=True))
    )
    selected_currency = request.GET.get("currency", "").upper()
    if selected_currency not in currencies:
        selected_currency = currencies[0] if currencies else "EUR"
    transactions = month_transactions.filter(currency=selected_currency).select_related(
        "import_batch", "auto_excluded_by", "custom_category"
    )
    partner_a_transactions = transactions.filter(partner=Partner.A)
    partner_b_transactions = transactions.filter(partner=Partner.B)
    settlement = settlements.filter(currency=selected_currency).first()
    payments = list(settlement.payments.all()) if settlement else []
    split = monthly_split(household, month)
    if settlement:
        split = settlement.split_a_basis_points
        summary = saved_summary(settlement)
    else:
        summary = calculate_settlement(transactions, split)
    payer, outstanding = outstanding_payment(summary, payments)
    summary["outstanding_minor"] = outstanding
    summary["outstanding_payer"] = payer
    summary["outstanding_receiver"] = other_partner(payer)

    partner_batches = {}
    for partner in (Partner.A, Partner.B):
        partner_batches[partner] = (
            household.imports.filter(
                partner=partner,
                transactions__transaction_date__gte=month,
                transactions__transaction_date__lt=end,
                currency=selected_currency,
            )
            .distinct()
            .first()
        )

    context = {
        "household": household,
        "can_invite": household.memberships.filter(user=request.user, partner=Partner.A).exists()
        and not household.memberships.filter(partner=Partner.B).exists(),
        "month": month,
        "month_value": month.strftime("%Y-%m"),
        "month_label": month.strftime("%B %Y"),
        "currency": selected_currency,
        "currencies": currencies,
        "partner_a_transactions": partner_a_transactions,
        "partner_b_transactions": partner_b_transactions,
        "partner_a_batch": partner_batches[Partner.A],
        "partner_b_batch": partner_batches[Partner.B],
        "summary": summary,
        "payments": payments,
        "saved_settlement": settlement,
        "settlement_ratio_a": split // 100,
        "settlement_ratio_b": 100 - split // 100,
        "rules": household.rules.filter(active=True),
        "categories": list(household.categories.all()),
        "today": timezone.localdate(),
        "ratio_a": split // 100,
        "ratio_b": 100 - split // 100,
        "ratio_locked": bool(settlement) or settlements.exists(),
    }
    return render(request, "ledger/dashboard.html", context)


@household_required
def upload_statement_view(request: HttpRequest, household: Household) -> HttpResponse:
    if request.method != "POST":
        return redirect("ledger:dashboard")
    form = UploadStatementForm(request.POST, request.FILES)
    if not form.is_valid():
        messages.error(
            request, " ".join(error for errors in form.errors.values() for error in errors)
        )
        return redirect("ledger:dashboard")
    replace_batch = None
    replace_batch_id = form.cleaned_data.get("replace_batch_id")
    if replace_batch_id:
        replace_batch = household.imports.filter(
            pk=replace_batch_id,
            partner=form.cleaned_data["partner"],
        ).first()
        if replace_batch is None:
            messages.error(request, "The import selected for replacement no longer exists.")
            return redirect("ledger:dashboard")
    try:
        result = import_statement(
            household=household,
            partner=form.cleaned_data["partner"],
            uploaded_file=form.cleaned_data["statement"],
            currency=form.cleaned_data["currency"],
            expense_direction=form.cleaned_data["expense_direction"],
            replace_batch=replace_batch,
        )
    except (DuplicateImport, ImportProblem) as exc:
        messages.error(request, str(exc))
        return redirect("ledger:dashboard")
    partner_name = household.partner_name(result.batch.partner)
    action = "Replaced the import with" if replace_batch else "Imported"
    note = f"{action} {result.imported} expenses for {partner_name}."
    if result.skipped:
        note += f" Skipped {result.skipped} non-expense or invalid rows."
    messages.success(request, note.strip())
    return redirect(dashboard_url(result.first_date.replace(day=1), result.batch.currency))


@household_required
def delete_import(request: HttpRequest, household: Household, batch_id: int) -> HttpResponse:
    if request.method != "POST":
        return redirect("ledger:dashboard")
    batch = get_object_or_404(household.imports, pk=batch_id)
    month = parse_month(request.POST.get("month"))
    currency = request.POST.get("currency", batch.currency).upper()
    filename = batch.original_filename
    deleted_transactions = batch.transactions.count()
    batch.delete()
    messages.success(
        request,
        f"Cleared {filename} and its {deleted_transactions} imported transactions.",
    )
    return redirect(dashboard_url(month, currency))


@household_required
def transaction_action(
    request: HttpRequest, household: Household, transaction_id: int
) -> HttpResponse:
    if request.method != "POST":
        return redirect("ledger:dashboard")
    item = get_object_or_404(Transaction, pk=transaction_id, household=household)
    action = request.POST.get("action")
    if action == "include":
        item.included = True
        item.exclusion_reason = ""
        item.auto_excluded_by = None
        item.save(update_fields=["included", "exclusion_reason", "auto_excluded_by"])
    elif action == "exclude":
        item.included = False
        item.exclusion_reason = "Excluded for this month"
        item.auto_excluded_by = None
        item.save(update_fields=["included", "exclusion_reason", "auto_excluded_by"])
    elif action == "always":
        rule, _ = ExclusionRule.objects.update_or_create(
            household=household,
            match_type=ExclusionRule.MatchType.EXACT_MERCHANT,
            match_value=item.normalized_description,
            defaults={"display_value": item.description, "active": True},
        )
        household.transactions.filter(normalized_description=item.normalized_description).update(
            included=False,
            exclusion_reason=f"Matched saved rule: {rule.display_value}",
            auto_excluded_by=rule,
        )
        messages.success(request, f"{item.description} will be excluded from future imports.")
    return redirect(dashboard_url(item.transaction_date.replace(day=1), item.currency))


@household_required
@transaction.atomic
def set_category(request: HttpRequest, household: Household, transaction_id: int) -> HttpResponse:
    if request.method != "POST":
        return redirect("ledger:dashboard")
    item = get_object_or_404(household.transactions, pk=transaction_id)
    destination = dashboard_url(item.transaction_date.replace(day=1), item.currency)
    form = CategoryForm(request.POST)
    if not form.is_valid():
        messages.error(
            request, " ".join(error for errors in form.errors.values() for error in errors)
        )
        return redirect(destination)

    data = form.cleaned_data
    match = normalize_merchant(data["match_text"]) if data["remember"] else ""
    if data["remember"] and (not match or match not in item.normalized_description):
        messages.error(request, "Enter match text that appears in this merchant name.")
        return redirect(destination)
    if data["remember"] and not (data["new_category"] or data["category_id"]):
        messages.error(request, "Choose or create a category to remember.")
        return redirect(destination)

    if data["new_category"]:
        category, _ = household.categories.get_or_create(
            normalized_name=normalize_merchant(data["new_category"]),
            defaults={"name": data["new_category"]},
        )
    elif data["category_id"]:
        category = get_object_or_404(household.categories, pk=data["category_id"])
    else:
        category = None
    item.custom_category = category
    item.save(update_fields=["custom_category"])
    if match:
        household.category_rules.update_or_create(match_text=match, defaults={"category": category})
        messages.success(request, f"Saved category and import rule for {data['match_text']}.")
    else:
        messages.success(request, "Category updated.")
    return redirect(destination)


@household_required
@transaction.atomic
def update_ratio(request: HttpRequest, household: Household) -> HttpResponse:
    if request.method != "POST":
        return redirect("ledger:dashboard")
    form = RatioForm(request.POST)
    month = parse_month(request.POST.get("month"))
    currency = request.POST.get("currency", "EUR").upper()
    household = Household.objects.select_for_update().get(pk=household.pk)
    if household.settlements.filter(month=month).exists():
        messages.error(request, "This month's split is locked because a settlement was saved.")
    elif form.is_valid():
        household.monthly_splits.update_or_create(
            month=month,
            defaults={"split_a_basis_points": form.cleaned_data["partner_a_percent"] * 100},
        )
        messages.success(request, "This month's split ratio has been updated.")
    else:
        messages.error(request, "Choose a split between 0% and 100%.")
    return redirect(dashboard_url(month, currency))


@household_required
@transaction.atomic
def record_payment(request: HttpRequest, household: Household) -> HttpResponse:
    if request.method != "POST":
        return redirect("ledger:dashboard")
    household = Household.objects.select_for_update().get(pk=household.pk)
    month = parse_month(request.POST.get("month"))
    currency = request.POST.get("currency", "EUR").upper()
    end = next_month(month)
    queryset = household.transactions.filter(
        transaction_date__gte=month,
        transaction_date__lt=end,
        currency=currency,
    )
    settlement = household.settlements.filter(month=month, currency=currency).first()
    split = monthly_split(household, month)
    if settlement:
        summary = saved_summary(settlement)
        payments = settlement.payments.all()
    else:
        summary = calculate_settlement(queryset, split)
        payments = []
    payer, outstanding = outstanding_payment(summary, payments)
    form_data = request.POST.copy()
    form_data["amount_minor"] = outstanding
    form_data["payer"] = payer
    form = PaymentForm(form_data)
    if outstanding and form.is_valid():
        if settlement is None:
            household.monthly_splits.get_or_create(
                month=month, defaults={"split_a_basis_points": split}
            )
            settlement = household.settlements.create(
                month=month,
                currency=currency,
                split_a_basis_points=split,
                total_minor=summary["total"],
                paid_a_minor=summary["paid_a"],
                paid_b_minor=summary["paid_b"],
                payer=summary["payer"],
                amount_due_minor=summary["amount_due"],
            )
        Payment.objects.create(
            settlement=settlement,
            payer=form.cleaned_data["payer"],
            amount_minor=form.cleaned_data["amount_minor"],
            paid_on=form.cleaned_data["paid_on"],
            note=form.cleaned_data["note"],
        )
        messages.success(request, "The settlement payment has been recorded.")
    elif not outstanding:
        messages.info(request, "This settlement is already fully paid.")
    else:
        messages.error(request, "Choose a valid payment date.")
    return redirect(dashboard_url(month, currency))


@household_required
def disable_rule(request: HttpRequest, household: Household, rule_id: int) -> HttpResponse:
    if request.method != "POST":
        return redirect("ledger:dashboard")
    rule = get_object_or_404(ExclusionRule, pk=rule_id, household=household)
    rule.active = False
    rule.save(update_fields=["active"])
    messages.success(request, f"The rule for {rule.display_value} has been disabled.")
    month = parse_month(request.POST.get("month"))
    currency = request.POST.get("currency", "EUR").upper()
    return redirect(dashboard_url(month, currency))
