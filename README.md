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

## ผลบนชุดทดสอบ

| ชุด | โมเดล | mAP50-95 | นับถูกทั้งถาด |
|---|---|---|---|
| NionDataset | YOLO11s | 0.970 | 431/433 |
| Yamazaki | YOLO11n | 0.918 | 40/42 |

## ข้อมูล

- NionDataset: https://universe.roboflow.com/nion/hh-rrizx (CC BY 4.0)
- Yamazaki: ถ่ายเอง ไม่ได้อัปโหลดรูปไว้ใน repo นี้
