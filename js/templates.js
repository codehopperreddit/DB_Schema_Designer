// Ready-made schemas, written in DBML
(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
    } else {
        root.Templates = factory();
    }
})(typeof self !== 'undefined' ? self : this, function () {
    return [
        {
            name: 'Online shop',
            description: 'Customers, products, orders and payments',
            dbml: `
Table categories [headercolor: #9b59b6] {
  id int [pk, increment]
  name varchar(100) [not null, unique]
}
Table products [headercolor: #9b59b6] {
  id int [pk, increment]
  category_id int [ref: > categories.id]
  name varchar(200) [not null]
  description text
  price decimal(10,2) [not null]
  stock int [not null, default: 0]
}
Table customers [headercolor: #3498db] {
  id int [pk, increment]
  name varchar(150) [not null]
  email varchar(255) [not null, unique]
  created_at datetime [not null, default: \`CURRENT_TIMESTAMP\`]
}
Table orders [headercolor: #2ecc71] {
  id int [pk, increment]
  customer_id int [not null, ref: > customers.id]
  status varchar(20) [not null, default: 'pending']
  shipping_address text [not null]
  ordered_at datetime [not null, default: \`CURRENT_TIMESTAMP\`]
}
Table order_items [headercolor: #2ecc71] {
  order_id int [pk, not null]
  product_id int [pk, not null, ref: > products.id]
  quantity int [not null, default: 1]
  unit_price decimal(10,2) [not null]
}
Table payments [headercolor: #f39c12] {
  id int [pk, increment]
  order_id int [not null, ref: > orders.id]
  amount decimal(10,2) [not null]
  method varchar(30) [not null]
  paid_at datetime
}
Ref: order_items.order_id > orders.id [delete: cascade]
`
        },
        {
            name: 'Blog',
            description: 'Authors, posts, comments and tags',
            dbml: `
Table users [headercolor: #3498db] {
  id int [pk, increment]
  name varchar(100) [not null]
  email varchar(255) [not null, unique]
  bio text
}
Table posts [headercolor: #2ecc71] {
  id int [pk, increment]
  author_id int [not null, ref: > users.id]
  title varchar(200) [not null]
  slug varchar(200) [not null, unique]
  body text [not null]
  is_published boolean [not null, default: false]
  published_at datetime
}
Table comments [headercolor: #f39c12] {
  id int [pk, increment]
  post_id int [not null]
  user_id int [not null, ref: > users.id]
  body text [not null]
  created_at datetime [not null, default: \`CURRENT_TIMESTAMP\`]
}
Table tags [headercolor: #9b59b6] {
  id int [pk, increment]
  name varchar(50) [not null, unique]
}
Table post_tags [headercolor: #9b59b6] {
  post_id int [pk, not null]
  tag_id int [pk, not null]
}
Ref: comments.post_id > posts.id [delete: cascade]
Ref: post_tags.post_id > posts.id [delete: cascade]
Ref: post_tags.tag_id > tags.id [delete: cascade]
`
        },
        {
            name: 'Booking system',
            description: 'Services, staff, opening hours and appointments',
            dbml: `
Table customers [headercolor: #3498db] {
  id int [pk, increment]
  name varchar(150) [not null]
  email varchar(255) [not null, unique]
  phone varchar(30)
}
Table staff [headercolor: #1abc9c] {
  id int [pk, increment]
  name varchar(150) [not null]
  email varchar(255) [not null, unique]
}
Table services [headercolor: #9b59b6] {
  id int [pk, increment]
  name varchar(150) [not null]
  duration_minutes int [not null]
  price decimal(10,2) [not null]
}
Table working_hours [headercolor: #1abc9c] {
  id int [pk, increment]
  staff_id int [not null]
  weekday int [not null, note: '1 is Monday, 7 is Sunday']
  opens_at varchar(5) [not null, note: 'For example 09:00']
  closes_at varchar(5) [not null, note: 'For example 17:30']
}
Table appointments [headercolor: #2ecc71] {
  id int [pk, increment]
  customer_id int [not null, ref: > customers.id]
  staff_id int [not null, ref: > staff.id]
  service_id int [not null, ref: > services.id]
  starts_at datetime [not null]
  ends_at datetime [not null]
  status varchar(20) [not null, default: 'booked']
  notes text
}
Ref: working_hours.staff_id > staff.id [delete: cascade]
`
        }
    ];
});
