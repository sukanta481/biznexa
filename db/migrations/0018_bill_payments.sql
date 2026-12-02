-- One row per payment received against a bill. Clients often pay in parts, and
-- bills.payment_date can only hold one date, so each new payment overwrote the
-- date of the one before it.
--
-- bills.paid_amount and payment_status stay, as totals derived from these
-- rows. bills.payment_date and payment_method hold the latest payment.

CREATE TABLE IF NOT EXISTS `bill_payments` (
  `id` INT(11) NOT NULL AUTO_INCREMENT,
  `bill_id` INT(11) NOT NULL,
  `amount` DECIMAL(12,2) NOT NULL,
  -- NULL only on rows carried over below, where the date was never recorded.
  `payment_date` DATE DEFAULT NULL,
  `payment_method` ENUM('cash','bank','upi','cheque','other') DEFAULT NULL,
  `bank_id` INT(11) DEFAULT NULL,
  `upi_id` INT(11) DEFAULT NULL,
  `reference` VARCHAR(100) DEFAULT NULL,
  `notes` TEXT DEFAULT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_bill_payments_bill` (`bill_id`, `payment_date`),
  CONSTRAINT `fk_bill_payments_bill`
    FOREIGN KEY (`bill_id`) REFERENCES `bills` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Carry over what each bill already has as a single row. Only the total and
-- the last date survive, so how an older bill was split cannot be recovered.
INSERT INTO `bill_payments` (`bill_id`, `amount`, `payment_date`, `payment_method`, `bank_id`, `upi_id`, `reference`, `notes`)
SELECT b.`id`, b.`paid_amount`, b.`payment_date`, b.`payment_method`, b.`payment_bank_id`, b.`payment_upi_id`,
       b.`payment_reference`, b.`payment_notes`
  FROM `bills` b
 WHERE b.`paid_amount` > 0
   AND NOT EXISTS (SELECT 1 FROM `bill_payments` p WHERE p.`bill_id` = b.`id`);
