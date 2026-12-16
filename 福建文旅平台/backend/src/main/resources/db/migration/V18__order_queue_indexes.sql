-- 核销码沿用订单号末十位。允许尾号碰撞，核销仍须使用完整订单号。
ALTER TABLE booking_order
 ADD INDEX ix_order_ticket_code ((RIGHT(order_no,10)),order_type),
 ADD INDEX ix_order_check_in (check_in,order_type,status),
 ADD INDEX ix_order_check_out (order_type,status,check_out),
 ADD INDEX ix_order_refund_queue (status,refunded_at,refund_rejected_at,refund_requested_at);
