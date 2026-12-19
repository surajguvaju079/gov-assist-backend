"""Synthetic legacy SQLite fixture; never reads the real application database."""
import io
import os
from pypdf import PdfWriter
from govassist.database import DATA_DIR, SessionLocal, User, Document, init_db
from govassist.security import hash_password
import hashlib
init_db()
writer = PdfWriter()
writer.add_blank_page(width=400, height=500)
out = io.BytesIO()
writer.write(out)
content = out.getvalue()
user_id, document_id = os.environ['FIXTURE_USER_ID'], os.environ['FIXTURE_DOCUMENT_ID']
(DATA_DIR / 'documents').mkdir(parents=True, exist_ok=True)
(DATA_DIR / 'documents' / f'{document_id}.pdf').write_bytes(content)
with SessionLocal() as db:
    db.add(User(id=user_id, email=os.environ['FIXTURE_EMAIL'], name='Migration fixture', role='ADMIN', password_hash=hash_password('Migration-Fixture-123!')))
    db.commit()
    db.add(Document(id=document_id, title='Synthetic migration fixture', source_url='https://example.gov.np/test', department='Testing', language='en', sha256=hashlib.sha256(content).hexdigest(), uploaded_by=user_id))
    db.commit()
