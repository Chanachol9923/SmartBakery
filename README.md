# Smart Bakery: Smart Checkout for Bakery

โปรเจกต์วิชา CS461 Deep Learning ถ่ายรูปถาดขนมแล้วให้ YOLO11 บอกว่ามีขนมอะไรกี่ชิ้น แล้วคิดราคารวมให้

## ในนี้มีอะไร

| โฟลเดอร์ | |
|---|---|
| `studio/` | เว็บแอป Bakery Studio: สแกนถาด คิดเงิน ติด label เทรน และเทียบโมเดล |
| `models/` | โมเดลที่เทรนแล้ว YOLO11 n, s, m บน NionDataset และ YamazakiDataset |
| `scripts/` | สคริปต์ช่วยเตรียมรูปและตรวจ label |
| `train.ipynb` | notebook ที่ใช้ทดลองเทรนช่วงแรก |
| `DOC/Model_Details.md` | ตัวเลขผลการทดลองทั้งหมด |

## วิธีรัน

```
pip install ultralytics
python studio/server.py
```

แล้วเปิด http://127.0.0.1:8740/

## เวอร์ชันออนไลน์ (Vercel)

repo นี้ deploy บน Vercel ได้เลย: เข้า vercel.com → Add New Project → เลือก repo นี้ → Deploy ไม่ต้องตั้งค่าเพิ่ม (ใช้ `vercel.json`)

บนเว็บใช้ได้แค่หน้าร้าน คือ ขาย (สแกนถาด/กล้อง/อัปโหลด/ภาพตัวอย่าง), ตะกร้า & ชำระเงิน, ยอดขาย และตั้งค่า
โมเดลรันในเบราว์เซอร์ด้วย onnxruntime-web (YOLO11s ของ Nion และ YOLO11n ของ Yamazaki)

ที่ทำบนเว็บไม่ได้ (หน้าจะล็อกไว้และบอกวิธีรันบนเครื่อง host):
- เทรนโมเดล เพราะต้องใช้ GPU และ PyTorch
- ชุดข้อมูล อัปโหลดรูป ตีกล่องด้วย AI และตรวจ label
- ประเมิน/เปรียบเทียบโมเดล และ Grad-CAM
- ยอดขายกับการตั้งค่าเก็บในเบราว์เซอร์นั้นเท่านั้น ไม่แชร์ข้ามเครื่อง

ถ้าเทรนโมเดลใหม่แล้วอยากอัปเดตเว็บ: `python studio/build_static.py` แล้ว push

## ผลบนชุดทดสอบ

| ชุด | โมเดล | mAP50-95 | นับถูกทั้งถาด |
|---|---|---|---|
| NionDataset | YOLO11s | 0.970 | 431/433 |
| Yamazaki | YOLO11n | 0.918 | 40/42 |

## ข้อมูล

- NionDataset: https://universe.roboflow.com/nion/hh-rrizx (CC BY 4.0)
- Yamazaki: ถ่ายเอง ใน repo มีแค่รูปตัวอย่างจากชุด test 40 รูป (studio/web/demo/img) ไว้ใช้กับปุ่มภาพตัวอย่าง
