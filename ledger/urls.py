from django.urls import path

from . import views

app_name = "ledger"

urlpatterns = [
    path("household/setup/", views.onboarding, name="onboarding"),
    path("household/invite/", views.invite_partner, name="invite_partner"),
    path(
        "household/invitations/<int:household_id>/accept/",
        views.accept_invitation,
        name="accept_invitation",
    ),
    path("", views.dashboard, name="dashboard"),
    path("upload/", views.upload_statement_view, name="upload"),
    path("imports/<int:batch_id>/delete/", views.delete_import, name="delete_import"),
    path("transactions/<int:transaction_id>/", views.transaction_action, name="transaction_action"),
    path("ratio/", views.update_ratio, name="update_ratio"),
    path("transactions/<int:transaction_id>/category/", views.set_category, name="set_category"),
    path("payments/", views.record_payment, name="record_payment"),
    path("rules/<int:rule_id>/disable/", views.disable_rule, name="disable_rule"),
]
