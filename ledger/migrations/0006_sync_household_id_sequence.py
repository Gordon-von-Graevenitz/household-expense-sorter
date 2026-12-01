from django.db import migrations
from django.db.models import Max


def sync_household_id_sequence(apps, schema_editor):
    connection = schema_editor.connection
    if connection.vendor != "postgresql":
        return

    household = apps.get_model("ledger", "Household")
    table = household._meta.db_table
    quoted_table = schema_editor.quote_name(table)
    with connection.cursor() as cursor:
        cursor.execute(f"LOCK TABLE {quoted_table} IN SHARE ROW EXCLUSIVE MODE")
        highest_id = household.objects.using(connection.alias).aggregate(Max("pk"))["pk__max"]
        if highest_id is None:
            return

        cursor.execute("SELECT pg_get_serial_sequence(%s, %s)", [table, household._meta.pk.column])
        sequence = cursor.fetchone()[0]
        cursor.execute("SELECT nextval(%s::regclass)", [sequence])
        reserved_id = cursor.fetchone()[0]
        if reserved_id < highest_id:
            cursor.execute("SELECT setval(%s::regclass, %s)", [sequence, highest_id])


class Migration(migrations.Migration):
    dependencies = [
        ("ledger", "0005_householdinvitation_householdmembership"),
    ]

    operations = [
        migrations.RunPython(sync_household_id_sequence, migrations.RunPython.noop),
    ]
